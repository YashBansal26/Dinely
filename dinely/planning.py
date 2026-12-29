from collections import Counter, defaultdict
from datetime import datetime, timedelta
from math import ceil

from .domain import IST, active_items, india_day, item_shares, line_total, outlet_stock, recipes


def local_time(stamp):
    return datetime.fromtimestamp(stamp / 1000, IST)


def sales(state):
    for bill in state["bills"]:
        if bill["outletId"] == state["outlet"]["id"] and bill["status"] == "paid":
            yield bill, bill
    for order in state["orders"]:
        if order["channel"] == "direct" and order["status"] in ("delivered", "collected"):
            yield order, order["quote"]


def menu_engineering(state, start, end):
    dishes = {}
    for sale, totals in sales(state):
        if not start <= local_time(sale["created"]).date() <= end:
            continue
        items = active_items(sale["items"])
        net = item_shares(items, dict(totals, total=totals["taxable"]))
        for item in items:
            row = dishes.setdefault(item["menuId"], dict(menuId=item["menuId"], name=item["name"],
                                    category=item.get("category", "Other"), sold=0, netSales=0,
                                    knownSales=0, ingredientCost=0, uncosted=0, costed=0))
            quantity = item["quantity"]
            amount = net[item["itemId"]]
            cost = item.get("unitCost")
            row["sold"] += quantity
            row["netSales"] += amount
            if cost is None:
                row["uncosted"] += quantity
            else:
                row["costed"] += quantity
                row["knownSales"] += amount
                row["ingredientCost"] += cost * quantity

    sections = defaultdict(list)
    for row in dishes.values():
        row["contribution"] = row["knownSales"] - row["ingredientCost"] if row["costed"] else None
        row["contributionPerPortion"] = round(row["contribution"] / row["costed"]) if row["costed"] else None
        sections[row["category"]].append(row)

    for group in sections.values():
        total_sold = sum(row["sold"] for row in group)
        total_costed = sum(row["costed"] for row in group)
        contribution = sum(row["contribution"] or 0 for row in group)
        for row in group:
            if row["uncosted"] or not total_costed:
                row["classification"] = "Needs cost data"
                continue
            popular = row["sold"] * len(group) * 10 >= total_sold * 7
            profitable = row["contribution"] * total_costed >= contribution * row["costed"] and row["contribution"] > 0
            row["classification"] = {
                (True, True): "Star", (True, False): "Plowhorse",
                (False, True): "Puzzle", (False, False): "Dog",
            }[popular, profitable]
    return sorted(dishes.values(), key=lambda row: (-row["sold"], row["name"]))


def forecast(state, start, count):
    today = datetime.fromisoformat(india_day()).date()
    order_map = {order["id"]: order for order in state["orders"]}
    buckets = {}
    for sale, _ in sales(state):
        order = order_map.get(sale.get("orderId"), sale)
        stamp = local_time(order["created"])
        if not today - timedelta(days=56) <= stamp.date() < today:
            continue
        day = buckets.setdefault(stamp.date(), dict(usage=Counter(), covers=Counter(), orders=Counter()))
        day["orders"][stamp.hour] += 1
        if order["channel"] == "dine-in":
            day["covers"][stamp.hour] += order.get("party", 1)
        for item in active_items(sale["items"]):
            for recipe in recipes(item):
                for ingredient, amount in recipe.items():
                    day["usage"][ingredient] += amount * item["quantity"]

    stock = {row["id"]: row for row in outlet_stock(state)}
    output = []
    for offset in range(count):
        target = start + timedelta(days=offset)
        weekday = [day for previous, day in buckets.items() if previous.weekday() == target.weekday()]
        observations = weekday or list(buckets.values())
        size = len(observations)
        booked = Counter()
        for reservation in state["reservations"]:
            if reservation.get("startAt") and reservation["status"] in ("confirmed", "held", "seated"):
                when = local_time(reservation["startAt"])
                if when.date() == target:
                    booked[when.hour] += reservation["party"]
        covers_baseline = sum(sum(day["covers"].values()) for day in observations) / size if size else 0
        booked_total = sum(booked.values())
        # Reservations are a lower bound on seated demand, not an addition to the typical day's covers.
        extra_covers = max(0, booked_total - covers_baseline)

        ingredients = []
        for key, row in stock.items():
            history = sum(day["usage"][key] for day in observations)
            plan = state["purchasing"]["plans"].get(key)
            baseline = history / size if size else plan["daily"] if plan else 0
            forecast_use = ceil(baseline + baseline / covers_baseline * extra_covers) if covers_baseline else ceil(baseline)
            if forecast_use or plan:
                ingredients.append(dict(id=key, name=row["name"], unit=row["unit"], expected=forecast_use,
                                        source="history" if size else "purchase plan"))
        hours = []
        for hour in range(24):
            typical_orders = sum(day["orders"][hour] for day in observations) / size if size else 0
            typical_covers = sum(day["covers"][hour] for day in observations) / size if size else 0
            covers = max(ceil(typical_covers), booked[hour])
            orders = max(ceil(typical_orders), ceil(booked[hour] / 4))
            if covers or orders:
                hours.append(dict(hour=hour, orders=orders, covers=covers, reserved=booked[hour],
                                  waiters=ceil(covers / 20), kitchen=ceil(orders / 8), cashiers=ceil(orders / 15)))
        output.append(dict(date=target.isoformat(), historyDays=size,
                           source="weekday" if weekday else "recent days" if size else "purchase plans and reservations",
                           reservedCovers=booked_total, ingredients=ingredients, staff=hours))
    remaining = {key: row["usable"] for key, row in stock.items()}
    for day in output:
        for item in day["ingredients"]:
            remaining[item["id"]] -= item["expected"]
            item["projectedStock"] = remaining[item["id"]]
    return output
