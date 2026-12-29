import csv
import io
import re
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from .store import MODIFIERS, now

SAMPLE_CSV = """type,id,amount
payment,DD-1187,761.00
payment,DD-1188,540.00
payment,DD-1189,1120.00
fee,PARTNER-01,-24.21
refund,RF-209,-63.00
refund,RF-209,-63.00
payout,BANK-1221,2270.79"""
IST = ZoneInfo("Asia/Kolkata")


def uid():
    return str(uuid4())


def require(condition, status, message):
    if not condition:
        raise HTTPException(status, message)


def lookup(entries, value, message, key="id"):
    item = next((entry for entry in entries if entry.get(key) == value), None)
    require(item is not None, 404, message)
    return item


def india_day(stamp=None):
    return datetime.fromtimestamp((now() if stamp is None else stamp) / 1000, IST).date().isoformat()


def order_code(order):
    return f"DD-{order['number']}"


def table_name(table_id):
    return f"Table {table_id:02}"


def audit(state, by, action, detail="", kind="system", **live):
    state["audit"].insert(0, dict(id=uid(), at=now(), by=by, action=action, detail=detail, kind=kind))
    state["revision"] += 1
    # Live events contain routing information only. Each role reloads its own projection.
    events = state["liveEvents"]
    events.append(dict(seq=state["revision"], type=kind, **live))
    del events[:-512]


def line_total(item):
    return item["quantity"] * (item["price"] + sum(option["price"] for option in item["modifiers"]))


def active_items(items):
    return [item for item in items if item.get("status") != "void"]


def priced_items(state, lines, order=None):
    result = []
    menu = {dish["id"]: dish for dish in state["menu"]}
    locked = order.get("menuSnapshot", {}) if order else {}
    for line in lines:
        current = menu.get(line.menuId)
        require(current, 404, "Dish not found.")
        require(not current["soldOut"], 409, f"{current['name']} is sold out.")
        dish = locked.get(line.menuId, current)
        require(line.version is None or line.version == dish["version"], 409, "Menu changed. Remove and re-add the dish to review its new price.")
        options = list(dict.fromkeys(line.options))
        require(all(option in dish["options"] for option in options), 422, "This dish does not use that modifier.")
        spices = {"less-spicy", "medium", "extra-spicy"}.intersection(options)
        require(len(spices) <= 1 and (not dish.get("spiceRequired") or spices), 422, "Choose one spice level.")
        fields = {key: dish[key] for key in ("name", "category", "price", "station", "minutes", "veg", "recipe", "version", "allergen")}
        item = dict(**fields, itemId=uid(), menuId=dish["id"], quantity=line.quantity, note=line.note, modifiers=[MODIFIERS[key] for key in options])
        item["unitCost"] = recipe_cost(state, item)
        result.append(item)
    return result


def bill_totals(items, discount, tax_bps):
    subtotal = sum(map(line_total, active_items(items)))
    require(0 <= discount <= subtotal, 422, "Discount must be between zero and the subtotal.")
    taxable = subtotal - discount
    tax = (taxable * tax_bps + 5000) // 10000
    return dict(subtotal=subtotal, discount=discount, taxable=taxable, cgst=tax, sgst=tax, total=taxable + 2 * tax)


def split_total(total, count):
    share, remainder = divmod(total, count)
    return [share + (index < remainder) for index in range(count)]


def bill_preview(order, request, outlet):
    if order.get("billing"):
        totals = order["billing"]["totals"]
    else:
        discount = request.discount
        if request.discountBps is not None:
            require(not discount, 422, "Use either a percentage or a fixed discount.")
            gross = sum(map(line_total, active_items(order["items"])))
            discount = (gross * request.discountBps + 5000) // 10000
        totals = bill_totals(order["items"], discount, order.get("taxBps", outlet["taxBps"]))
    return totals


def item_shares(items, totals):
    """Allocate the final amount proportionally using the largest remainders."""
    entries = active_items(items)
    subtotal = totals["subtotal"]
    if not subtotal:
        return {}
    parts = [divmod(line_total(item) * totals["total"], subtotal) for item in entries]
    leftover = totals["total"] - sum(amount for amount, _ in parts)
    extras = set(sorted(range(len(parts)), key=lambda index: -parts[index][1])[:leftover])
    return {item["itemId"]: parts[index][0] + (index in extras) for index, item in enumerate(entries)}


def next_bill_number(state, day):
    year, month, _ = map(int, day.split("-"))
    fy = year if month >= 4 else year - 1
    outlet = state["outlet"]["id"]
    series = "KRM" if outlet == "koramangala" else outlet.upper()
    prefix = f"{series}/{fy % 100:02}-{(fy + 1) % 100:02}/"
    if "billYear" not in state:
        last = state["bills"][-1]["number"] if state["bills"] else prefix
        state["billYear"] = last.rsplit("/", 1)[0] + "/"
    if state["billYear"] != prefix:
        state.update(billYear=prefix, nextBill=1)
    number = f"{prefix}{state['nextBill']:05}"
    state["nextBill"] += 1
    return number


def accepting_orders(outlet):
    expiry = outlet.get("licenceExpiry")
    return outlet["direct"] and (not expiry or expiry >= india_day())


def check_date(value):
    try:
        return date.fromisoformat(value)
    except ValueError as error:
        raise HTTPException(422, "Enter a valid date.") from error


def quote(state, input):
    outlet = state["outlet"]
    require(accepting_orders(outlet), 409, "Direct ordering is paused.")
    items = priced_items(state, input.items)
    amounts = bill_totals(items, 0, outlet["taxBps"])
    require(amounts["subtotal"] >= outlet["minimum"], 422, f"The minimum food order is ₹{outlet['minimum'] / 100:g}.")
    distance = input.distance if input.fulfilment == "delivery" else 0
    require(distance <= outlet["radius"], 422, f"Delivery is available within {outlet['radius']:g} km. Pickup is available outside this area.")
    extra = max(Decimal(0), Decimal(str(distance)) - 2)
    delivery = 3000 + int((extra * 1000).quantize(Decimal(1), rounding=ROUND_HALF_UP)) if input.fulfilment == "delivery" else 0
    amounts["total"] += delivery + outlet["dinerFee"]
    return dict(**amounts, items=items, distance=distance, delivery=delivery, dinerFee=outlet["dinerFee"],
                restaurantFee=outlet["restaurantFee"], taxBps=outlet["taxBps"], feeVersion=outlet.get("version", 1))


def ticket(state, order, items, sent_at=None):
    at = now() if sent_at is None else sent_at
    ready = at + max(item["minutes"] for item in items) * 60000
    kot = state["nextKot"]
    state["nextKot"] += 1
    for item in items:
        duration = item["minutes"] * 60000
        due = at + duration if item.get("category") == "Drinks" else ready
        order["items"].append(dict(item, status="queued", kot=kot, sentAt=at, startAt=due - duration,
                                   readyAt=due, acknowledged=not order["alert"]))
    order["status"] = "queued"
    return dict(kot=kot, readyAt=ready)


def send_service_order(state, input, actor):
    table = lookup(state["floor"], input.tableId, "Table not found.") if input.channel == "dine-in" else None
    if table:
        require(input.orderId is None or input.orderId == table["orderId"], 409, "Table order changed. Check the current party.")
        require(input.tableSince is None or input.tableSince == table["since"], 409, "Table changed. Check the current party.")
    existing = table["orderId"] if table else input.orderId
    order = lookup(state["orders"], existing, "Order not found.") if existing else None
    items = priced_items(state, input.items, order)
    if order:
        require(order["outletId"] == state["outlet"]["id"], 404, "Order not found.")
        require(order["channel"] == input.channel and order["tableId"] == input.tableId, 409, "This order belongs to another table or channel.")
        require(not order.get("billing") and not order.get("billId"), 409, "The order is locked for billing.")
    require(not table or table["status"] in ("seated", "ready"), 409, "Seat the table before sending an order.")
    if not order:
        order = dict(id=uid(), number=state["nextOrder"], tableId=table["id"] if table else None, channel=input.channel,
                     items=[], status="open", alert="", created=now(), payments=[], outletId=state["outlet"]["id"], party=table["party"] if table else 0,
                     taxBps=state["outlet"]["taxBps"], menuSnapshot={dish["id"]: dish for dish in state["menu"]})
        state["nextOrder"] += 1
        state["orders"].append(order)
        if table:
            table["orderId"] = order["id"]
    if input.alert and input.alert != order["alert"]:
        order["alert"] = input.alert
        for item in order["items"]:
            if item["status"] in ("queued", "blocked"):
                item["acknowledged"] = False
    result = ticket(state, order, items)
    if table:
        table["status"] = "seated"
    audit(state, actor, f"KOT-{result['kot']} sent to kitchen", table_name(table["id"]) if table else order_code(order), "order",
          kot_no=f"KOT-{result['kot']}", channel=order["channel"])
    return dict(result, orderId=order["id"])


def outlet_stock(state):
    output = []
    for item in state["ingredients"]:
        expected = sum(entry["qty"] for entry in item["movements"])
        diff = None if item.get("counted") is None else item["counted"] - item.get("countExpected", expected)
        batches = []
        for movement in item["movements"]:
            if movement["qty"] > 0:
                batches.append([movement.get("expiry") or "9999-12-31", movement["qty"]])
            else:
                needed = -movement["qty"]
                for batch in sorted(batches):
                    used = min(batch[1], needed)
                    batch[1] -= used
                    needed -= used
                    if not needed:
                        break
        expired = sum(quantity for expiry, quantity in batches if expiry < india_day())
        output.append(dict(item, expected=expected, difference=diff, expired=expired, usable=expected - expired,
                           value=None if diff is None else round(diff * item["cost"] / 10)))
    return output


def recipes(item):
    return [item.get("recipe", {}), *(option.get("recipe", {}) for option in item.get("modifiers", []))]


def recipe_cost(state, item):
    if not item.get("recipe"):
        return None
    costs = {entry["id"]: entry["cost"] for entry in state["ingredients"]}
    amount = sum(costs[key] * grams for recipe in recipes(item) for key, grams in recipe.items())
    return (amount + 5) // 10


def reduce_stock(state, order):
    if order.get("stockReduced"):
        return
    stock = {entry["id"]: entry for entry in state["ingredients"]}
    for item in active_items(order["items"]):
        for recipe in recipes(item):
            for ingredient, qty in recipe.items():
                stock[ingredient]["movements"].append(dict(at=now(), qty=-qty * item["quantity"], reason=f"{order_code(order)} · {item['name']}"))
    order["stockReduced"] = True


def refund_record(state, order, amount, reason, by, status):
    entry = dict(ref=f"RF-{state['nextRefund']}", orderId=order["id"], amount=amount, reason=reason, by=by, status=status, at=now())
    state["nextRefund"] += 1
    state["refunds"].insert(0, entry)
    return entry


def cancel_prepaid(state, order, reason, actor):
    require(order["status"] == "awaiting", 409, "This order has already been handled.")
    order.update(status="cancelled", cancellationReason=reason)
    refund_record(state, order, order["quote"]["total"], reason, actor, "completed")
    audit(state, actor, f"{order_code(order)} cancelled", f"{reason} · simulated refund", "billing")


def expire_orders(state, at=None):
    stamp = now() if at is None else at
    for order in state["orders"]:
        if order["status"] == "awaiting" and stamp - order["created"] >= 300000:
            cancel_prepaid(state, order, "Acceptance timed out", "Dinely")


def day_report(state, day=None):
    day = day or india_day()
    channels = {key: dict(channel=key, orders=0, sales=0, tax=0, fees=0, foodCost=0, missingRecipe=0) for key in ("dine-in", "takeaway", "direct")}
    bills = [bill for bill in state["bills"] if bill["outletId"] == state["outlet"]["id"] and india_day(bill["created"]) == day]
    direct = [dict(order["quote"], channel="direct", items=order["items"]) for order in state["orders"] if order["channel"] == "direct" and order["status"] not in ("cancelled", "awaiting") and india_day(order["created"]) == day]
    dishes = {}
    for sale in bills + direct:
        channel = channels[sale["channel"]]
        channel["orders"] += 1
        channel["sales"] += sale["taxable"]
        channel["tax"] += sale["cgst"] + sale["sgst"]
        channel["fees"] += sale.get("restaurantFee", 0)
        for item in active_items(sale["items"]):
            dish = dishes.setdefault(item["name"], dict(name=item["name"], quantity=0, sales=0))
            dish["quantity"] += item["quantity"]
            dish["sales"] += line_total(item)
            cost = item["unitCost"] if "unitCost" in item else recipe_cost(state, item)
            channel["missingRecipe"] += cost is None
            channel["foodCost"] += (cost or 0) * item["quantity"]
    return dict(day=day, sales=sum(entry["sales"] for entry in channels.values()), count=len(bills) + len(direct),
                cash=sum(payment["amount"] for bill in bills for payment in bill["payments"] if payment["method"] == "cash"),
                channels=list(channels.values()), dishes=sorted(dishes.values(), key=lambda entry: -entry["quantity"]),
                refunds=sum(entry["amount"] for entry in state["refunds"] if entry["status"] == "completed" and india_day(entry["at"]) == day),
                close=next((entry for entry in state["reports"] if entry["day"] == day), None))


def parse_amount(value):
    parsed = re.fullmatch(r"(-?)([0-9]{1,8})(?:\.([0-9]{1,2}))?", value.strip())
    require(parsed, 422, "Amounts must use up to two decimal places.")
    return (-1 if parsed[1] else 1) * (int(parsed[2]) * 100 + int((parsed[3] or "").ljust(2, "0")))


def reconcile(state, raw, sample):
    try:
        reader = csv.reader(io.StringIO(raw.lstrip("\ufeff")), strict=True)
        require(next(reader, []) == ["type", "id", "amount"], 422, "Expected CSV columns type,id,amount.")
        rows = [(number, row) for number, row in enumerate(reader, start=2) if row]
    except csv.Error as exc:
        require(False, 422, f"Could not read settlement CSV: {exc}")
    require(2 <= len(rows) <= 1000, 422, "Provide between 2 and 1,000 rows.")
    payments = {order_code(order): order["quote"]["total"] for order in state["orders"] if order["channel"] == "direct"}
    refunds = {entry["ref"]: -entry["amount"] for entry in state["refunds"] if entry["status"] == "completed"}
    if sample or raw.strip().replace("\r\n", "\n").lstrip("\ufeff") == SAMPLE_CSV:
        payments = {"DD-1187": 76100, "DD-1188": 54000, "DD-1189": 112000}
        refunds = {"RF-209": -6300}
    totals = dict(sales=0, fees=0, refunds=0)
    seen, proof, records = {}, [], []
    received = None
    for line, row in rows:
        require(len(row) == 3, 422, f"Invalid CSV row on line {line}.")
        kind, reference, value = map(str.strip, row)
        require(kind in ("payment", "fee", "refund", "payout") and 0 < len(reference) <= 80, 422, f"Unexpected type or reference on line {line}.")
        amount = parse_amount(value)
        require(amount >= 0 if kind in ("payment", "payout") else amount <= 0, 422, f"Invalid amount sign on line {line}.")
        records.append(dict(type=kind, id=reference, amount=amount, line=line))
        if kind == "payout":
            require(received is None, 422, "Include exactly one bank payout.")
            received = amount
            continue
        if (kind, reference) in seen:
            proof.append(dict(reason=f"{kind.capitalize()} {reference} listed twice", lines=[seen[kind, reference], line]))
            continue
        seen[kind, reference] = line
        if kind == "fee":
            totals["fees"] += amount
            continue
        ledger = payments if kind == "payment" else refunds
        expected = ledger.get(reference, 0)
        if expected != amount:
            proof.append(dict(reason=f"{reference} differs from the Dinely ledger", lines=[line]))
        totals["sales" if kind == "payment" else "refunds"] += expected
    require(received is not None and any(kind == "payment" for kind, _ in seen), 422, "Include payments and one payout.")
    require(sum(row["amount"] for row in records if row["type"] != "payout") == received,
            422, "File total does not match the payout. Check the CSV amounts.")
    # The demo processor charges 1% of gross payments, rounded once per payout.
    agreed_fee = -((totals["sales"] + 50) // 100)
    reported_fee = totals["fees"]
    if abs(reported_fee - agreed_fee) * 10000 > totals["sales"]:
        proof.append(dict(reason="Partner fee differs from the agreed 1% rate",
                          amount=abs(reported_fee - agreed_fee),
                          lines=[row["line"] for row in records if row["type"] == "fee"]))
    totals["fees"] = agreed_fee
    expected = sum(totals.values())
    difference = received - expected
    if not proof and difference:
        reason = "Rounding difference" if abs(difference) < 100 else "Payout differs from the partner ledger"
        proof.append(dict(reason=reason, lines=[]))
    return dict(id=uid(), created=now(), **totals, expected=expected, received=received, difference=difference, proof=proof, records=records, status="open" if proof else "matched", events=[])


NUMBERS = dict(a=1, an=1, one=1, ek=1, two=2, do=2, three=3, teen=3, four=4, char=4, chaar=4, five=5, paanch=5, six=6)
NUMBERS.update(dict(zip("एक दो तीन चार पाँच छह ಒಂದು ಎರಡು ಮೂರು ನಾಲ್ಕು ಐದು ಆರು".split(), (1, 2, 3, 4, 5, 6) * 2)))
MENU_ALIASES = {
    "biryani": ("chicken biriyani", "चिकन बिरयानी", "ಚಿಕನ್ ಬಿರಿಯಾನಿ"),
    "raita": ("रायता", "ರಾಯ್ತಾ"),
    "naan": ("बटर नान", "ಬೆಣ್ಣೆ ನಾನ್"),
    "dal": ("दाल मखनी", "ದಾಲ್ ಮಖನಿ"),
    "paneer-tikka": ("पनीर टिक्का", "ಪನೀರ್ ಟಿಕ್ಕಾ"),
    "soda": ("मसाला सोडा", "ಮಸಾಲಾ ಸೋಡಾ"),
}
ALLERGY_MESSAGE = "For an allergy please call the restaurant before you order."
ALLERGY_QUERY = re.compile(
    r"allerg|alerg|intoleran|anaphyla|coeliac|celiac|sensitivity|sensitive to|"
    r"cross[- ]?(?:contact|contamination)|epi[- ]?pen|gluten|lactose|nuts?\b|cashew|"
    r"sesame|shellfish|almond|pistachio|hazelnut|walnut|groundnut|soy(?:a)?\b|"
    r"dairy|milk[- ]free|egg[- ]free|wheat[- ]free|contains?\b|safe (?:to|for)|"
    r"(?:can(?:not|'t)?|should|could|may) (?:i|my|we|a|someone)|"
    r"(?:avoid|without|no|free of|any|include|has|have|uses?|with) (?:any )?(?:eggs?|milk|wheat|fish|mustard)|"
    r"moongphali|mungfali|kaju|badam|doodh|एलर्जी|मूंगफली|काजू|दूध|ಅಲರ್ಜಿ|ಗೋಡಂಬಿ|ಕಡಲೆಕಾಯಿ|ಹಾಲು"
)


def suggest(state, text):
    from difflib import SequenceMatcher

    text = text.lower()
    output = dict(items=[], version="local-menu-v1", message="")
    if ALLERGY_QUERY.search(text):
        return dict(output, message=ALLERGY_MESSAGE)
    matches = []
    available = [dish for dish in state["menu"] if not dish["soldOut"]]
    if re.search(r"\bpizzas?\b", text) and not any("pizza" in dish["name"].lower() for dish in available):
        best = sorted(available, key=lambda dish: ("paneer" in text and "paneer" not in dish["name"].lower(),
                                                    -SequenceMatcher(None, text, dish["name"].lower()).ratio()))
        return dict(output, alternatives=[dish["name"] for dish in best[:3]], message="Pizza is unavailable. Try one of these dishes.")
    for dish in available:
        names = (dish["name"].lower(), *MENU_ALIASES.get(dish["id"], ()))
        labels = "|".join(re.escape(name) for name in names)
        pattern = r"(?<!\w)(?:(\d{1,2}|" + "|".join(NUMBERS) + r")\s+)?(" + labels + r")s?(?!\w)"
        matches.extend((match, dish) for match in re.finditer(pattern, text))
    taken = []
    for match, dish in sorted(matches, key=lambda entry: (entry[0].start(), -len(entry[0][0]))):
        start, end = match.span()
        if any(start < right and end > left for left, right in taken):
            continue
        if re.search(r"\b(no|without|skip|cancel|don't add|do not add)\s+(the\s+)?$", text[:start]):
            continue
        taken.append((start, end))
        word = match[1] or "1"
        qty = int(word) if word.isdigit() else NUMBERS[word]
        if 1 <= qty <= 50 and not any(item["menuId"] == dish["id"] for item in output["items"]):
            spice = next((option for pattern, option in ((r"\b(?:less spicy|mild)\b", "less-spicy"),
                          (r"\bmedium\b", "medium"), (r"\b(?:extra spicy|hot|thodi spicy)\b", "extra-spicy"))
                          if option in dish["options"] and re.search(pattern, text)), None)
            if dish.get("spiceRequired") and not spice:
                return dict(output, items=[], question=f"Which spice level for {dish['name']}?",
                            message=f"Choose a spice level for {dish['name']} in the menu.")
            output["items"].append(dict(menuId=dish["id"], quantity=qty, options=[spice] if spice else [], note="", version=dish["version"]))
            if spice and qty > 1:
                output["question"] = f"Use this spice level for all {qty} portions of {dish['name']}?"
    output["message"] = "Review the dishes and quantities before adding them." if output["items"] else "No available dishes matched. Try a dish name from this menu."
    if not output["items"]:
        best = sorted(available, key=lambda dish: -SequenceMatcher(None, text, dish["name"].lower()).ratio())
        output["alternatives"] = [dish["name"] for dish in best[:3]]
    return output

