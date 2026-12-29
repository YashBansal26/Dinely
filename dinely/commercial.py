import re
from hashlib import sha256
from secrets import compare_digest, randbelow, token_urlsafe

from fastapi import HTTPException, Query, Request
from fastapi.responses import JSONResponse

from . import commercial_models as m, loyalty, procurement, reservations
from .domain import accepting_orders, audit, check_date, india_day, lookup, require, uid
from .store import now, new_branch


def all_outlets(root):
    return [root, *root["branches"].values()]


def outlet_summary(state):
    outlet = state["outlet"]
    return {key: outlet[key] for key in ("id", "name", "area", "city", "postalCode")}


def fee_statement(state, month):
    saved = state["feeInvoices"].get(month)
    if saved:
        return saved
    lines = []
    for order in state["orders"]:
        if order["channel"] != "direct" or order["status"] not in ("delivered", "collected"):
            continue
        day = india_day(order.get("fulfilledAt", order["created"]))
        if day.startswith(month):
            lines.append(dict(order=order["number"], date=day, version=order["quote"]["feeVersion"],
                              fee=order["quote"]["restaurantFee"]))
    return dict(month=month, outlet=outlet_summary(state), lines=lines, total=sum(line["fee"] for line in lines),
                currency="INR", status="preview")


def register(api, store, permit, change, throttle, idem, local_demo):
    def guest_for(state, token):
        return loyalty.verified_guest(state, token)

    def guest_token(request):
        return request.headers.get("x-guest-token", "")

    @api.get("/public/network")
    def network(q: str = Query(default="", max_length=60), postal: str = Query(default="", pattern=r"^(?:[1-9]\d{5})?$")):
        query = q.strip().casefold()
        result = []
        for state in all_outlets(store.read_root()):
            outlet = outlet_summary(state)
            dishes = [dish["name"] for dish in state["menu"] if not dish["soldOut"] and query in dish["name"].casefold()]
            if query and not dishes and query not in " ".join(outlet.values()).casefold():
                continue
            if postal and postal != outlet["postalCode"]:
                continue
            result.append(dict(outlet, open=accepting_orders(state["outlet"]), dishes=dishes[:4] if query else []))
        return sorted(result, key=lambda row: (not row["open"], row["name"], row["area"]))

    @api.get("/settings/outlets")
    def outlets(request: Request):
        state = store.read()
        permit(state, request)
        root = store.read_root()
        return [outlet_summary(row) for row in all_outlets(root) if permit_outlet(root, row, request)]

    def permit_outlet(root, branch, request):
        # Resolve the caller against each outlet's role assignments.
        from .store import BRANCH
        selected = BRANCH.set(branch["outlet"]["id"])
        try:
            return bool(permit(store._scope(root), request, check_query=False))
        except HTTPException as error:
            if error.status_code == 401:
                return False
            raise
        finally:
            BRANCH.reset(selected)

    @api.post("/settings/outlets")
    def add_outlet(input: m.NewOutlet, request: Request):
        with change(request, "settings") as (state, user):
            require(user["role"] == "owner", 403, "Only the owner can add an outlet.")
            root_id = store.read_root()["outlet"]["id"]
            require(input.id != root_id and input.id not in state["branches"], 409, "This outlet identifier already exists.")
            check_date(input.licenceExpiry)
            state["branches"][input.id] = new_branch(state, input.model_dump())
            audit(state, user["name"], "Outlet added", input.area)
            return outlet_summary(state["branches"][input.id])

    @api.post("/settings/assignments")
    def assign(input: m.OutletAssignment, request: Request):
        with change(request, "settings") as (state, user):
            require(user["role"] == "owner" and input.role != "owner", 403, "Only the owner can assign branch roles.")
            require(input.outlet in state["branches"] or input.outlet == store.read_root()["outlet"]["id"], 404, "Outlet not found.")
            person = lookup(state["staff"], input.staff, "Staff member not found.")
            require(person["role"] != "owner" and all(0 <= day < 7 for day in input.days), 422, "Choose valid days and staff.")
            row = next((row for row in state["assignments"] if row["staff"] == input.staff and row["outlet"] == input.outlet), None)
            if row is None:
                row = {}
                state["assignments"].append(row)
            row.update(input.model_dump())
            audit(state, user["name"], "Branch assignment updated", input.outlet)
            return row

    @api.post("/settings/reservation-policy")
    def policy(input: m.ReservationPolicy, request: Request):
        with change(request, "settings") as (state, user):
            available = {row["id"] for row in state["floor"]}
            require(input.opens < input.closes and all(a != b and {a, b} <= available for a, b in input.joinableTables),
                    422, "Check opening hours and joinable tables.")
            state["outlet"].update(reservationHours=[input.opens, input.closes], walkInPercent=input.walkInPercent,
                                   joinableTables=sorted({tuple(sorted(pair)) for pair in input.joinableTables}))
            audit(state, user["name"], "Reservation policy updated")
            return {"ok": True}

    @api.get("/tables/availability")
    @api.get("/public/reservations/availability")
    def availability(request: Request, date: str, time: str = Query(pattern=r"^([01]\d|2[0-3]):[0-5]\d$"),
                     guests: int = Query(ge=1, le=20)):
        state = store.read()
        online = "/public/" in request.url.path
        if not online:
            permit(state, request, "floor")
        start = reservations.slot(date, time, guests, state["outlet"])
        return dict(available=reservations.table_options(state, start, guests, online),
                    alternatives=reservations.alternatives(state, start, guests, online))

    @api.post("/reservations/book")
    @api.post("/public/reservations")
    def reserve(input: m.Booking, request: Request):
        online = "/public/" in request.url.path
        with store.write() as state:
            user = guest_for(state, input.guestToken) if online else permit(state, request, "floor")
            start = reservations.slot(input.date, input.time, input.party, state["outlet"])

            def save():
                booking = reservations.book(state, start, input.party, input.name, input.tableIds, user["name"], online)
                if booking and online:
                    booking["guestId"] = user["id"]
                    user.setdefault("reservations", []).append(dict(id=booking["id"], outlet=state["outlet"]["id"],
                                                                    time=booking["startAt"], party=booking["party"]))
                return booking

            entry = idem(state, request, user["id"], save)
            if entry is None:
                choices = reservations.table_options(state, start, input.party, online)
                choices += reservations.alternatives(state, start, input.party, online)
                return JSONResponse(dict(error="That slot is no longer available.", alternatives=choices[:5]), status_code=409)
            return {key: value for key, value in entry.items() if key != "guestId"}

    @api.post("/reservations/{booking_id}/review")
    def review_booking(booking_id: str, input: m.BookingUpdate, request: Request):
        with change(request, "floor") as (state, user):
            entry = lookup(state["reservations"], booking_id, "Reservation not found.")
            return reservations.cancel(state, entry, user["name"], input.action == "no-show")

    @api.get("/purchases")
    def purchases(request: Request):
        state = store.read()
        permit(state, request, "stock")
        return dict(state["purchasing"], proposals=procurement.proposals(state))

    @api.post("/suppliers")
    def supplier(input: m.Supplier, request: Request):
        with change(request, "settings") as (state, user):
            entry = dict(id=uid(), **input.model_dump())
            state["purchasing"]["suppliers"][entry["id"]] = entry
            audit(state, user["name"], "Supplier added", input.name, "stock")
            return entry

    @api.post("/purchase-plans/{ingredient}")
    def plan(ingredient: str, input: m.PurchasePlan, request: Request):
        with change(request, "stock") as (state, user):
            lookup(state["ingredients"], ingredient, "Ingredient not found.")
            require(input.supplier in state["purchasing"]["suppliers"] and input.coverDays >= input.leadDays,
                    422, "Choose a supplier and cover at least the lead time.")
            state["purchasing"]["plans"][ingredient] = input.model_dump()
            audit(state, user["name"], "Purchase plan updated", ingredient, "stock")
            return input

    @api.post("/purchases")
    def purchase(input: m.PurchaseRequest, request: Request):
        with change(request, "stock") as (state, user):
            return idem(state, request, user["id"], lambda: procurement.request_order(state, input.ingredient, input.quantity, user["name"]))

    @api.post("/purchases/{purchase_id}")
    def review(purchase_id: str, input: m.PurchaseUpdate, request: Request):
        with change(request, "stock") as (state, user):
            require(input.action == "receive" or user["role"] in ("owner", "manager"), 403, "A manager must review the purchase.")
            if input.expiry:
                check_date(input.expiry)
            row = lookup(state["purchasing"]["orders"], purchase_id, "Purchase not found.")
            return idem(state, request, user["id"], lambda: procurement.update_order(state, row, actor=user["name"], **input.model_dump()))

    @api.post("/public/guest/challenge")
    def challenge(input: m.Challenge, request: Request):
        require(local_demo(request), 503, "Phone verification is available in the local demo.")
        throttle(request, "guest-challenge", 5, 60000)
        code = str(100000 + randbelow(900000))
        with store.write() as state:
            entries = state["loyalty"]["challenges"]
            for expired in [key for key, row in entries.items() if row["until"] <= now()]:
                del entries[expired]
            entries[sha256(input.phone[-10:].encode()).hexdigest()] = dict(code=code, until=now() + 300000)
        return {"demoCode": code}

    @api.post("/public/guest/verify")
    def verify(input: m.Verify, request: Request):
        throttle(request, "guest-verify", 5, 60000)
        with store.write() as state:
            loyalty_state = state["loyalty"]
            phone = sha256(input.phone[-10:].encode()).hexdigest()
            entry = loyalty_state["challenges"].get(phone)
            require(entry and entry["until"] > now() and compare_digest(entry["code"], input.code), 401, "The verification code is invalid or expired.")
            del loyalty_state["challenges"][phone]
            guest = next((row for row in loyalty_state["guests"].values() if row["phone"] == phone), None)
            if not guest:
                require(input.name.strip(), 422, "Enter your first name.")
                guest = dict(id=uid(), phone=phone, name=input.name.split()[0], ledger=[], consents=[], inbox=[])
                loyalty_state["guests"][guest["id"]] = guest
            token = token_urlsafe(32)
            guest.update(token=sha256(token.encode()).hexdigest(), tokenUntil=now() + 36000000)
            loyalty.apply_consent(guest, input.consents)
            return dict(guest=loyalty.guest_view(guest), token=token)

    @api.get("/public/guest")
    def guest_account(request: Request):
        return loyalty.guest_view(guest_for(store.read(), guest_token(request)))

    @api.post("/public/guest/consent")
    def consent(input: m.Consent, request: Request):
        with store.write() as state:
            guest = guest_for(state, guest_token(request))
            loyalty.apply_consent(guest, input.choices)
            audit(state, "Guest", "Consent updated", ", ".join(input.choices))
            return loyalty.guest_view(guest)

    @api.post("/public/guest/delete")
    def delete_guest(request: Request):
        with store.write() as state:
            guest = guest_for(state, guest_token(request))
            del state["loyalty"]["guests"][guest["id"]]
            access = state["assistantAccess"]
            removed_grants = {key for key, row in access["grants"].items() if row["guestId"] == guest["id"]}
            access["grants"] = {key: row for key, row in access["grants"].items() if key not in removed_grants}
            access["drafts"] = {key: row for key, row in access["drafts"].items() if row["grantId"] not in removed_grants}
            for branch in all_outlets(state):
                for row in branch["reservations"]:
                    if row.get("guestId") == guest["id"]:
                        row.pop("guestId")
                        row["name"] = "Guest"
            holds = state["loyalty"].get("holds", {})
            for key in [key for key, row in holds.items() if row["guestId"] == guest["id"]]:
                del holds[key]
            audit(state, "Guest", "Guest data removed", "Financial records retained without guest contact details")
            return {"ok": True}

    @api.get("/loyalty/guest/{guest_id}")
    def find_guest(guest_id: str, request: Request):
        state = store.read()
        require(permit(state, request, "pay"), 401, "Sign in to continue.")
        guest = loyalty.find_guest(state, guest_id)
        return dict(id=guest["id"], name=guest["name"], balance=loyalty.available(state, guest))

    @api.get("/campaigns")
    def campaigns(request: Request):
        state = store.read()
        require(permit(state, request)["role"] == "owner", 403, "Only the owner can view campaigns.")
        return [dict(row, eligible=sum(1 for _ in loyalty.audience(state, row["minVisits"], row["inactiveDays"])))
                for row in state["loyalty"]["campaigns"]]

    @api.post("/campaigns")
    def draft_campaign(input: m.Campaign, request: Request):
        with change(request, "settings") as (state, user):
            require(user["role"] == "owner", 403, "Only the owner can prepare a campaign.")
            entry = dict(id=uid(), **input.model_dump(), status="draft", created=now())
            state["loyalty"]["campaigns"].append(entry)
            return entry

    @api.post("/campaigns/{campaign_id}/send")
    def send(campaign_id: str, request: Request):
        with change(request, "settings") as (state, user):
            require(user["role"] == "owner", 403, "Only the owner can send a campaign.")
            item = lookup(state["loyalty"]["campaigns"], campaign_id, "Campaign not found.")
            result = loyalty.send_campaign(state, item)
            audit(state, user["name"], "Campaign approved", f"{result['delivered']} eligible guests")
            return result

    @api.get("/finance/fees/{month}")
    def fees(month: str, request: Request):
        state = store.read()
        permit(state, request, "finance")
        validate_month(month)
        return fee_statement(state, month)

    @api.post("/finance/fees/{month}")
    def issue(month: str, request: Request):
        with change(request, "finance") as (state, user):
            validate_month(month)
            require(month < india_day()[:7], 422, "Issue an invoice after the month ends.")
            invoice = fee_statement(state, month)
            if invoice["status"] == "preview":
                invoice.update(status="issued", number=f"FF-{state['outlet']['id'].upper()}-{month}", issuedAt=now())
                state["feeInvoices"][month] = invoice
                audit(state, user["name"], "Flat-fee invoice issued", invoice["number"])
            return invoice


def validate_month(month):
    require(re.fullmatch(r"\d{4}-\d{2}", month), 422, "Choose a valid month.")
    check_date(month + "-01")
