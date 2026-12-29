import asyncio
import json
import re
from contextlib import asynccontextmanager, contextmanager, suppress
from datetime import datetime
from hashlib import sha256
from secrets import token_urlsafe
from threading import Lock
from urllib.parse import urlparse

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from . import advanced, assistant_access, commercial, delivery, loyalty, models as m, pooling, reservations, setting
from .domain import (
    IST, SAMPLE_CSV, accepting_orders, active_items, audit, bill_preview, cancel_prepaid, check_date,
    day_report, expire_orders, india_day, item_shares, lookup, next_bill_number, recipe_cost,
    order_code, outlet_stock, priced_items, quote, reconcile, reduce_stock, refund_record, require,
    send_service_order, split_total, suggest, table_name, ticket, uid,
)
from .store import BRANCH, HASHER, MODIFIERS, ROLES, ROOT, Store, now, verify
from .partners import Partners

RULES = {
    "floor": {"owner", "manager", "waiter", "cashier"},
    "orders": {"owner", "manager", "waiter", "cashier"},
    "kitchen": {"owner", "manager", "kitchen"},
    "pay": {"owner", "manager", "cashier"},
    "menu": {"owner", "manager"},
    "availability": {"owner", "manager", "kitchen"},
    "stock": {"owner", "manager", "store"},
    "finance": {"owner", "accountant"},
    "refunds": {"owner", "manager", "accountant", "cashier"},
    "settings": {"owner", "manager"},
}
COOKIE = dict(httponly=True, samesite="strict", path="/")
IP_LOCAL = {"127.0.0.1", "::1", "localhost", "testclient"}


def fingerprint(text):
    return sha256(text.encode()).hexdigest()


def select_fields(entry, fields):
    return {key: entry[key] for key in fields.split() if key in entry}


def profile(entry):
    return select_fields(entry, "id name role email outletId active")


def safe_menu(entry):
    return {key: value for key, value in entry.items() if key != "recipe"}


def safe_order(order, waiter=False):
    result = select_fields(order, "id number tableId channel status created alert fulfilment promisedAt")
    result["items"] = [select_fields(item, "itemId menuId name category price quantity status kot modifiers note version readyAt") for item in order["items"]]
    if not waiter:
        result.update(select_fields(order, "payments billing billId issue"))
    if order.get("menuSnapshot") and not order.get("billId"):
        result["lockedMenu"] = [safe_menu(dish) for dish in order["menuSnapshot"].values()]
    return result


def kitchen_order(order):
    result = select_fields(order, "id number tableId channel status created alert acknowledgedBy promisedAt fulfilment")
    result["items"] = []
    for item in order["items"]:
        view = select_fields(item, "itemId name quantity station kot status note acknowledged sentAt startAt readyAt voidReason voidAck startedAt completedAt allergen")
        view["modifiers"] = [dict(name=entry["name"]) for entry in item["modifiers"]]
        result["items"].append(view)
    return result


def public_order(state, order):
    return dict(**select_fields(order, "number status created fulfilment promisedAt issue cancellationReason"),
                total=order["quote"]["total"], items=[select_fields(item, "itemId quantity name") for item in order["items"]],
                refunds=[select_fields(entry, "ref amount status") for entry in state["refunds"] if entry["orderId"] == order["id"]],
                phone=state["outlet"]["phone"])


def create_app(store=None, demo=None):
    store = store or Store()
    demo = setting("DEMO", "1") != "0" if demo is None else demo
    attempt_lock = Lock()
    attempts = {}
    partners = Partners(demo)

    def run_clock():
        at = now()
        root = store.read_root()
        if any(pool["status"] == "planned" and at >= pool["expiresAt"]
               for pool in root["deliveryPools"].values()):
            with store.write(all_outlets=True) as current:
                pooling.expire(current, at)
        for branch in commercial.all_outlets(root):
            due = any((order["status"] == "awaiting" and order["created"] + 300000 <= at)
                      or delivery.needs_dispatch(order, at) for order in branch["orders"])
            due = due or next(reservations.due_holds(branch, at), None) is not None
            if due:
                token = BRANCH.set(branch["outlet"]["id"])
                try:
                    with store.write() as state:
                        expire_orders(state)
                        delivery.dispatch(state, at)
                        reservations.hold_reservations(state)
                finally:
                    BRANCH.reset(token)

    async def tick():
        while True:
            await asyncio.sleep(2)
            await asyncio.to_thread(run_clock)

    @asynccontextmanager
    async def lifespan(_app):
        await asyncio.to_thread(store.initialize)
        await asyncio.to_thread(run_clock)
        task = asyncio.create_task(tick())
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    app = FastAPI(title="Dinely", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)
    api = APIRouter()

    @app.middleware("http")
    async def request_boundary(request, call_next):
        if request.url.path.startswith("/api/") and request.method == "POST":
            origin = request.headers.get("origin")
            if origin and urlparse(origin).netloc != request.headers.get("host"):
                return JSONResponse(dict(error="Request origin is not allowed."), status_code=403)
            if not request.headers.get("content-type", "").lower().startswith("application/json"):
                return JSONResponse(dict(error="Send a JSON request."), status_code=415)
            if len(await request.body()) > 1000000:
                return JSONResponse(dict(error="Request is too large."), status_code=413)
            if "idempotency-key" in request.headers:
                try:
                    request.state.payload = fingerprint(json.dumps(await request.json(), sort_keys=True))
                except (ValueError, UnicodeError):
                    return JSONResponse(dict(error="Invalid JSON request."), status_code=400)
        branch = request.headers.get("x-dinely-outlet")
        public_outlet = re.match(r"/api/(?:v1/)?public/outlets/([a-z0-9-]+)/", request.url.path)
        if public_outlet:
            branch = public_outlet[1]
        agent_outlet = re.match(r"/api/(?:v1/)?agent/outlets/([a-z0-9-]+)/", request.url.path)
        if agent_outlet:
            branch = agent_outlet[1]
        stream_path = re.fullmatch(r"/api/(?:v1/)?outlets/([a-z0-9-]+)/live-stream", request.url.path)
        if stream_path:
            branch = stream_path[1]
        order_path = re.match(r"/api/(?:v1/)?public/orders/([^/]+)", request.url.path)
        if branch or order_path:
            root = await asyncio.to_thread(store.read_root)
            if order_path and not branch:
                branch = next((row["outlet"]["id"] for row in root["branches"].values()
                               if any(order.get("tracking") == order_path[1] for order in row["orders"])), None)
            if branch and branch != root["outlet"]["id"] and branch not in root["branches"]:
                return JSONResponse(dict(error="Outlet not found."), status_code=404)
        token = BRANCH.set(branch)
        try:
            response = await call_next(request)
        finally:
            BRANCH.reset(token)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["X-Frame-Options"] = "DENY"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(HTTPException)
    async def error_response(_request, error):
        return JSONResponse(dict(error=error.detail), status_code=error.status_code, headers=error.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_response(_request, error):
        issue = error.errors()[0]
        location = ".".join(map(str, issue["loc"][1:])) or "the request"
        return JSONResponse(dict(error=f"Check {location}. {issue['msg']}"), status_code=422)

    def throttle(request, key, limit, period, *, increment=True, by_client=True):
        current = now()
        with attempt_lock:
            if len(attempts) > 1000:
                for entry in tuple(attempts):
                    if attempts[entry][1] <= current:
                        attempts.pop(entry)
            scope = (request.client.host if by_client else None, key)
            count, expiry = attempts.get(scope, (0, 0))
            if expiry <= current:
                count, expiry = 0, current + period
            if count >= limit:
                raise HTTPException(429, "Too many attempts. Try again in a few minutes.",
                                    headers={"Retry-After": str(max(1, (expiry - current + 999) // 1000))})
            if increment:
                attempts[scope] = count + 1, expiry

    def assigned(state, user):
        if not user or not user["active"]:
            return None
        outlet = state["outlet"]["id"]
        if user["role"] == "owner":
            return dict(user, outletId=outlet)
        today = datetime.fromtimestamp(now() / 1000, IST).weekday()
        grant = next((row for row in state["assignments"] if row["staff"] == user["id"] and row["outlet"] == outlet), None)
        if grant:
            if today in grant["days"] and (grant["endsAt"] is None or grant["endsAt"] > now()):
                return dict(user, role=grant["role"], outletId=outlet)
            return None
        return user if user["outletId"] == outlet else None

    def check_login(request, state, email, value, field, duration):
        key = field + ":" + email.lower()
        throttle(request, key, 5, duration, increment=False)
        user = assigned(state, next((entry for entry in state["staff"] if entry["email"] == email.lower()), None))
        if not user or not verify(user[field], value):
            throttle(request, key, 5, duration)
            raise HTTPException(401, "Invalid sign-in details.")
        with attempt_lock:
            attempts.pop((request.client.host, key), None)
        return user

    def session_user(state, request):
        token = request.cookies.get("dd_session")
        if not token:
            return None
        identifier = fingerprint(token)
        session = next((item for item in state["sessions"] if item["id"] == identifier and item["expires"] > now()), None)
        if not session:
            return None
        if session.get("device") and not any(device["active"] and device["id"] == session["device"]
                                             and device["outletId"] == state["outlet"]["id"] for device in state["devices"]):
            return None
        return assigned(state, next((user for user in state["staff"] if user["id"] == session["userId"]), None))

    def permit(state, request, scope=None, check_query=True):
        user = session_user(state, request)
        require(user, 401, "Sign in to continue.")
        requested = request.query_params.get("outlet") or request.query_params.get("outlet_id")
        require(not check_query or not requested or requested == user["outletId"], 404, "Outlet not found.")
        require(scope is None or user["role"] in RULES[scope], 403, "Your role does not allow this action.")
        return user

    @contextmanager
    def change(request, scope):
        with store.write() as state:
            yield state, permit(state, request, scope)

    def start_session(state, request, response, user, device=None):
        token = token_urlsafe(32)
        old = fingerprint(request.cookies.get("dd_session", ""))
        max_age = 36000
        state["sessions"] = [entry for entry in state["sessions"] if entry["expires"] > now() and entry["id"] != old]
        state["sessions"].append(dict(id=fingerprint(token), userId=user["id"], expires=now() + max_age * 1000, device=device))
        response.set_cookie("dd_session", token, max_age=max_age, secure=request.url.scheme == "https", **COOKIE)
        audit(state, user["name"], "Staff sign-in", ROLES[user["role"]])
        return dict(user=profile(user), demo=demo and request.client.host in IP_LOCAL)

    def manager_approval(state, pin, request):
        if not pin:
            return False
        throttle(request, "approval", 5, 300000, increment=False)
        for entry in state["staff"]:
            manager = assigned(state, entry)
            if manager and manager["role"] in ("owner", "manager") and verify(manager["pinHash"], pin):
                return manager["name"]
        throttle(request, "approval", 5, 300000)
        return False

    def idem(state, request, actor, callback):
        key = request.headers.get("idempotency-key", "")
        if not key:
            return callback()
        require(re.fullmatch(r"[a-zA-Z0-9_-]{8,100}", key), 422, "Invalid retry key.")
        index = f"{actor}:{request.url.path}:{key}"
        state["processed"] = {name: item for name, item in state["processed"].items() if item["at"] > now() - 86400000}
        if index not in state["processed"]:
            state["processed"][index] = dict(result=callback(), at=now(), digest=request.state.payload)
        else:
            require(state["processed"][index].get("digest") == request.state.payload, 422, "Retry key reused with a different request.")
        return state["processed"][index]["result"]

    def get_table(state, identifier):
        return lookup(state["floor"], identifier, "Table not found for this outlet.")

    def get_order(state, identifier):
        order = lookup(state["orders"], identifier, "Order not found for this outlet.")
        require(order["outletId"] == state["outlet"]["id"], 404, "Order not found for this outlet.")
        return order

    def get_tracking(state, tracking):
        return lookup(state["orders"], tracking, "Order link not found.", key="tracking")

    @api.get("/health")
    def health():
        return {"ok": True}

    @api.get("/me")
    def me(request: Request):
        user = permit(store.read(), request)
        return dict(user=profile(user), permissions=[key for key, roles in RULES.items() if user["role"] in roles])

    @api.get("/outlets/{outlet_id}/live")
    def live(outlet_id: str, request: Request, after: int = 0):
        state = store.read()
        user = permit(state, request)
        require(user["outletId"] == outlet_id, 404, "Outlet not found.")
        events = state["liveEvents"]
        first = events[0]["seq"] if events else state["revision"] + 1
        require(first - 1 <= after <= state["revision"], 410, "Reload the full outlet state.")
        return dict(last_seq=state["revision"], events=[event for event in events if event["seq"] > after])

    @api.get("/outlets/{outlet_id}/live-stream")
    async def live_stream(outlet_id: str, request: Request):
        state = await asyncio.to_thread(store.read)
        user = permit(state, request)
        require(outlet_id == user["outletId"] and user["role"] in RULES["kitchen"] | RULES["floor"],
                403, "Live service is unavailable for this role.")

        async def updates():
            previous = None
            last_sent = 0
            while not await request.is_disconnected():
                snapshot = await asyncio.to_thread(store.read)
                current_user = session_user(snapshot, request)
                if not current_user or current_user["role"] != user["role"]:
                    yield 'event: session-ended\ndata: {}\n\n'
                    break
                revision = snapshot["revision"]
                if revision != previous or now() - last_sent >= 12000:
                    yield f"data: {revision}\n\n"
                    previous = revision
                    last_sent = now()
                await asyncio.sleep(0.15)

        return StreamingResponse(updates(), media_type="text/event-stream",
                                 headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store"})

    @api.get("/bills/{bill_id}")
    @api.get("/outlets/{outlet_id}/bills/{bill_id}")
    def bill_details(bill_id: str, request: Request, outlet_id: str | None = None):
        state = store.read()
        user = permit(state, request)
        require(user["role"] in RULES["pay"] | RULES["finance"], 403, "You cannot read a bill.")
        bill = lookup(state["bills"], bill_id, "Bill not found.")
        require(bill["outletId"] == user["outletId"] and outlet_id in (None, user["outletId"]), 404, "Bill not found.")
        return bill

    @api.post("/integrations/{name}-events")
    async def receive_partner_event(name: str, request: Request):
        require(name in ("payment", "delivery"), 404, "Unknown partner.")
        raw = await request.body()
        timestamp = request.headers.get("x-timestamp", "")
        signature = request.headers.get("x-signature", "")

        def receive():
            with store.write() as state:
                return partners.receive(state, name, timestamp, signature, raw)

        return await asyncio.to_thread(receive)

    @api.get("/session")
    def session(request: Request):
        user = session_user(store.read(), request)
        return dict(user=profile(user) if user else None, demo=demo and request.client.host in IP_LOCAL, roles=ROLES)

    @api.post("/auth/demo")
    def demo_login(input: m.Demo, request: Request, response: Response):
        require(demo and request.client.host in IP_LOCAL, 404, "Demo sign-in is unavailable.")
        with store.write() as state:
            user = assigned(state, lookup(state["staff"], input.role, "Demo role not found."))
            require(user, 403, "This role has no active assignment at this outlet.")
            return start_session(state, request, response, user)

    @api.post("/auth/login")
    def login(input: m.Login, request: Request, response: Response):
        with store.write() as state:
            user = check_login(request, state, input.email, input.password, "passwordHash", 900000)
            return start_session(state, request, response, user)

    @api.post("/auth/pin")
    def pin_login(input: m.PinLogin, request: Request, response: Response):
        with store.write() as state:
            token = fingerprint(request.cookies.get("dd_device", ""))
            device = next((entry for entry in state["devices"] if entry["id"] == token and entry["active"]
                           and entry["outletId"] == state["outlet"]["id"]), None)
            require(device, 403, "This browser is not a registered staff device.")
            user = check_login(request, state, input.email, input.pin, "pinHash", 300000)
            return start_session(state, request, response, user, device["id"])

    @api.post("/auth/logout")
    def logout(request: Request, response: Response):
        identifier = fingerprint(request.cookies.get("dd_session", ""))
        with store.write() as state:
            state["sessions"] = [entry for entry in state["sessions"] if entry["id"] != identifier]
        response.delete_cookie("dd_session", **COOKIE)
        return {"ok": True}

    @api.get("/state")
    def staff_state(request: Request):
        state = store.read()
        user = permit(state, request)

        def has(scope):
            return user["role"] in RULES[scope]

        outlet = state["outlet"] if has("settings") else select_fields(state["outlet"], "id name area city")
        view = dict(outlet=outlet, revision=state["revision"], user=profile(user), demo=demo and request.client.host in IP_LOCAL)
        orders = [order for order in state["orders"] if order["outletId"] == user["outletId"]]
        if has("floor"):
            events = {"ready", "billing", "reservation", "order", "table"}
            bookings = [select_fields(row, "id tableId tableIds name party status startAt endAt time") for row in state["reservations"]]
            view.update(floor=state["floor"], reservations=bookings, activity=[entry for entry in state["audit"] if entry["kind"] in events][:12])
        if has("orders"):
            waiter = user["role"] == "waiter"
            view.update(orders=[safe_order(order, waiter) for order in orders if not waiter or
                                (order["channel"] != "direct" and order["status"] != "paid")],
                        menu=list(map(safe_menu, state["menu"])), modifiers=MODIFIERS)
        if has("kitchen"):
            inactive = {"paid", "served", "delivered", "collected", "cancelled", "open"}
            view.update(kitchen=[kitchen_order(order) for order in orders if order["status"] not in inactive
                                 or any(item.get("voidAck") is False for item in order["items"])],
                        kitchenMenu=[select_fields(dish, "id name station soldOut") for dish in state["menu"]])
        if has("menu"):
            view.update(menu=[dict(dish, unitCost=recipe_cost(state, dish)) for dish in state["menu"]],
                        modifiers=MODIFIERS, ingredientOptions=[select_fields(item, "id name unit") for item in state["ingredients"]])
            if user["role"] == "owner":
                view["menuTargets"] = [commercial.outlet_summary(row) for key, row in state["branches"].items()
                                       if key != state["outlet"]["id"]]
        if has("stock"):
            view["stock"] = outlet_stock(state)
        if has("refunds"):
            refundable = []
            for order in orders:
                if order["channel"] != "direct" or order["status"] not in ("collected", "delivered"):
                    continue
                amounts = order["quote"]
                parts = item_shares(order["items"], dict(amounts, total=amounts["taxable"] + amounts["cgst"] + amounts["sgst"]))
                items = [dict(**select_fields(item, "name itemId quantity"), amount=parts[item["itemId"]]) for item in order["items"]]
                refunded = sum(entry["amount"] for entry in state["refunds"] if entry["orderId"] == order["id"])
                refundable.append(dict(**select_fields(order, "id number status issue"), total=amounts["total"],
                                       remaining=amounts["total"] - refunded, items=items))
            view.update(refunds=state["refunds"], refundable=refundable)
        if has("finance"):
            view.update(settlements=state["settlements"], report=day_report(state), stockSummary=outlet_stock(state))
        if has("pay"):
            view["bills"] = [bill for bill in state["bills"] if bill["outletId"] == user["outletId"]]
        if has("settings"):
            device = fingerprint(request.cookies.get("dd_device", ""))
            staff = state["staff"] if user["role"] == "owner" else [entry for entry in state["staff"] if assigned(state, entry)]
            view.update(staff=list(map(profile, staff)), devices=[dict(entry, current=entry["id"] == device)
                        for entry in state["devices"] if entry["outletId"] == state["outlet"]["id"]], audit=state["audit"][:100])
        if has("pay"):
            view["deliveries"] = [dict(id=order["id"], number=order["number"], **order["deliveryJob"])
                                  for order in orders if order.get("deliveryJob")]
        return view

    @api.post("/tables/{table_id}/action")
    def table_action(table_id: int, input: m.TableAction, request: Request):
        with change(request, "floor") as (state, user):
            table = get_table(state, table_id)
            status = table["status"]
            bookings = [entry for entry in state["reservations"]
                        if table_id in entry.get("tableIds", [entry["tableId"]]) and entry["status"] == "held"]
            detail = ""
            if input.action == "seat":
                joined = bookings[0].get("tableIds", [table_id]) if bookings else [table_id]
                require(not bookings or bookings[0]["tableId"] == table_id, 409, "Seat the party from the first joined table.")
                capacity = sum(get_table(state, key)["seats"] for key in joined)
                require(status in ("free", "held") and input.party and input.party <= capacity, 409, "Choose a table with enough seats.")
                if status == "free":
                    end = now() + reservations.duration(input.party)
                    require(not any(row["status"] == "confirmed" and row["startAt"] < end and table_id in row["tableIds"]
                                    for row in state["reservations"]), 409, "Another reservation begins before this seating would finish.")
                table.update(status="seated", party=input.party)
                if len(joined) > 1:
                    table["joined"] = joined[1:]
                    for key in joined[1:]:
                        get_table(state, key).update(status="seated", party=0, joinedTo=table_id)
                for entry in bookings:
                    entry["status"] = "seated"
                detail = f"{input.party} guests"
            elif input.action == "clean":
                require(status == "cleaning", 409, "This table is not awaiting cleaning.")
                table.update(status="free", party=0, orderId=None)
                for key in table.pop("joined", []):
                    child = get_table(state, key)
                    child.pop("joinedTo", None)
                    child.update(status="free", since=now())
            elif input.action == "bill":
                require(table["orderId"] and status in ("seated", "ready", "billing"), 409, "This table has no order to bill.")
                table["status"] = "billing"
                detail = f"{table['party']} guests · {table['section']}"
            elif input.action == "release":
                require(status == "held", 409, "Only a held table can be released.")
                table["status"] = "free"
                for entry in bookings:
                    entry["status"] = "cancelled"
                    for key in entry.get("tableIds", []):
                        get_table(state, key).update(status="free", since=now())
            else:
                target = get_table(state, input.target)
                require(status == "seated" and not table.get("joined") and not table.get("joinedTo")
                        and target["status"] == "free" and target["seats"] >= table["party"], 409, "Choose an available table with enough seats.")
                target.update(status=status, orderId=table["orderId"], party=table["party"], since=now())
                if table["orderId"]:
                    get_order(state, table["orderId"])["tableId"] = target["id"]
                table.update(status="free", party=0, orderId=None)
                detail = f"To {table_name(target['id'])}"
            table["since"] = now()
            names = dict(seat="seated", clean="is available", bill="bill requested", release="released", move="moved")
            audit(state, user["name"], f"{table_name(table_id)} {names[input.action]}", detail, "billing" if input.action == "bill" else "table")
            return {"table": table}

    @api.post("/reservations")
    def reserve(input: m.Reservation, request: Request):
        with change(request, "floor") as (state, user):
            table = get_table(state, input.tableId)
            require(table["status"] == "free" and input.party <= table["seats"], 409, "This table is unavailable for that party.")
            table.update(status="held", since=now())
            state["reservations"].append(dict(**input.model_dump(), id=uid(), status="held"))
            audit(state, user["name"], f"{table_name(table['id'])} reserved", f"{input.name} · {input.party} guests", "reservation")
            return {"ok": True}

    @api.post("/orders")
    def send_order(input: m.OrderInput, request: Request):
        with change(request, "orders") as (state, user):
            def send():
                return send_service_order(state, input, user["name"])

            return idem(state, request, user["id"], send)

    @api.post("/orders/{order_id}/serve")
    def serve(order_id: str, request: Request):
        with change(request, "orders") as (state, user):
            order = get_order(state, order_id)
            require(order["channel"] != "direct" and order["status"] == "ready", 409, "Wait for all dishes to be ready.")
            order["status"] = "served"
            for item in active_items(order["items"]):
                item["status"] = "served"
            if order["tableId"]:
                table = get_table(state, order["tableId"])
                if table["status"] != "billing":
                    table["status"] = "seated"
            audit(state, user["name"], f"{order_code(order)} served", "All dishes collected from the pass", "ready")
            return {"ok": True}

    @api.post("/orders/{order_id}/items/{item_id}/void")
    def void_item(order_id: str, item_id: str, input: m.Reason, request: Request):
        with change(request, "orders") as (state, user):
            order = get_order(state, order_id)
            require(not order.get("billing") and order["channel"] != "direct", 409, "Use a refund for a finalized order.")
            approved_by = manager_approval(state, input.pin, request)
            require(approved_by, 403, "A manager PIN is required to remove a sent dish.")
            item = lookup(order["items"], item_id, "Dish not found.", key="itemId")
            require(item["status"] != "void", 409, "This dish was already removed.")
            item.update(status="void", voidReason=input.reason, voidAck=False, approvedBy=approved_by)
            if order["status"] == "served":
                order["status"] = "queued"
            audit(state, user["name"], f"{item['name']} voided", f"{input.reason} · Approved by {approved_by}", "order")
            return {"ok": True}

    @api.post("/kitchen/{order_id}")
    def kitchen_action(order_id: str, input: m.KitchenAction, request: Request):
        with change(request, "kitchen") as (state, user):
            order = get_order(state, order_id)
            action = input.action
            if action == "reject":
                require(input.reason, 422, "Enter a reason for declining this order.")
                cancel_prepaid(state, order, input.reason, user["name"])
                return {"ok": True}
            if action == "accept":
                require(order["status"] == "awaiting" and now() - order["created"] < 300000, 409, "This order is no longer waiting for acceptance.")
                items, order["items"] = order["items"], []
                order["promisedAt"] = now() + 60000 * input.minutes
                planned = ticket(state, order, items)
                delivery.plan(order, planned["readyAt"])
                delivery.dispatch(state, now())
                reduce_stock(state, order)
            elif action in ("picked-up", "delivered", "collected"):
                require(request.client.host in IP_LOCAL, 403, "Simulation is local only.")
                return partners.simulate(state, "delivery", user["name"], order_id=order_id, status=action)
            else:
                require(order["status"] in ("queued", "cooking", "ready", "served"), 409, "This order is not in the kitchen.")
                items = [item for item in order["items"] if item["itemId"] in input.itemIds]
                require(items and len(items) == len(set(input.itemIds)), 422, "Choose valid dishes on this order.")
                target = {"start": "cooking", "ready": "ready", "blocked": "blocked"}.get(action)
                if target and all(item["status"] == target for item in items):
                    return {"ok": True}
                for item in items:
                    stage = item["status"]
                    if action == "ack":
                        item.update(acknowledged=True, acknowledgedBy=user["name"], acknowledgedAt=now())
                        order["acknowledgedBy"] = user["name"]
                    elif action == "start":
                        require(stage in ("queued", "blocked") and item.get("acknowledged", True), 409, "Confirm the allergy note before starting.")
                        item.update(status="cooking", startedAt=now())
                    elif action == "ready":
                        require(stage == "cooking", 409, "Start the dish before marking it ready.")
                        item.update(status="ready", completedAt=now())
                    elif action == "void-ack":
                        require(stage == "void", 409, "This dish was not voided.")
                        item["voidAck"] = True
                    else:
                        require(stage in ("queued", "cooking"), 409, "The dish has already completed.")
                        item["status"] = "blocked"
                current = active_items(order["items"])
                if current and all(item["status"] in ("ready", "served") for item in current):
                    if order["status"] != "served":
                        order["status"] = "ready"
                    if order["tableId"]:
                        table = get_table(state, order["tableId"])
                        if table["status"] != "billing":
                            table["status"] = "ready"
                else:
                    order["status"] = "cooking" if any(item["status"] == "cooking" for item in current) else "queued"
                    if not current and not any(item.get("voidAck") is False for item in order["items"]):
                        order["status"] = "cancelled"
                        if order["tableId"]:
                            get_table(state, order["tableId"]).update(status="seated", orderId=None)
            name = table_name(order["tableId"]) if order["tableId"] else order_code(order)
            at_pass = action == "ready" and order["status"] == "ready"
            audit(state, user["name"], f"{name} is ready" if at_pass else f"{name} · {action}", "All dishes ready at the pass" if at_pass else "Kitchen update", "ready" if at_pass else "order")
            return {"ok": True}

    @api.post("/billing/{order_id}/quote")
    def bill_quote(order_id: str, input: m.BillQuote, request: Request):
        state = store.read()
        permit(state, request, "pay")
        order = get_order(state, order_id)
        require(order["channel"] != "direct", 409, "Direct orders are already prepaid.")
        totals, _ = loyalty_quote(state, order, input)
        return dict(totals, shares=split_total(totals["total"], input.shares), byItem=item_shares(order["items"], totals))

    @api.post("/deliveries/{order_id}/simulate")
    def simulate_rider(order_id: str, input: m.RiderUpdate, request: Request):
        with change(request, "pay") as (state, user):
            require(demo and request.client.host in IP_LOCAL, 403, "Simulation is local only.")
            order = get_order(state, order_id)
            job = order.get("deliveryJob")
            require(job and job["attempts"], 409, "Wait for a rider request.")
            return partners.simulate(state, "delivery", user["name"], order_id=order_id,
                                     status=input.status, reference=job["attempts"][-1]["reference"])

    def loyalty_quote(state, order, input):
        guest = None
        if not order.get("billing") and input.guestId:
            guest = loyalty.find_guest(state, input.guestId)
        if not order.get("billing") and input.loyaltyPoints:
            require(guest and loyalty.available(state, guest) >= input.loyaltyPoints, 422, "The guest does not have enough points.")
            require(not input.discount and input.discountBps is None, 422, "Use a loyalty benefit or a manual discount.")
            input = input.model_copy(update={"discount": input.loyaltyPoints * 50})
        return bill_preview(order, input, state["outlet"]), guest

    @api.post("/billing/{order_id}/payment")
    def payment(order_id: str, input: m.Payment, request: Request):
        with change(request, "pay") as (state, user):
            def record():
                order = get_order(state, order_id)
                require(order["channel"] != "direct" and not order.get("billId") and active_items(order["items"]), 409, "This order cannot take a payment.")
                billing = order.get("billing")
                totals, guest = loyalty_quote(state, order, input)
                reason = "Loyalty benefit" if input.loyaltyPoints and not billing else input.reason
                require(billing or not totals["discount"] or reason, 422, "Enter a discount reason.")
                approved_by = None
                if not billing and totals["discount"] * 10 > totals["subtotal"]:
                    approved_by = manager_approval(state, input.pin, request)
                    require(approved_by, 403, "A manager PIN is required above a 10% discount.")
                reserved = [entry for entry in order["payments"] if entry["status"] != "failed"]
                balance = totals["total"] - sum(entry["amount"] for entry in reserved)
                require(input.expectedTotal in (None, totals["total"]) and input.expectedBalance in (None, balance),
                        409, "The bill changed. Review the updated balance.")
                require(not reserved or bool(input.itemIds) == bool(reserved[0].get("itemIds")),
                        409, "Continue the split method used for the first payment.")
                if input.itemIds:
                    parts = item_shares(order["items"], totals)
                    selected = set(input.itemIds)
                    claimed = {key for entry in reserved for key in entry["itemIds"]}
                    require(len(selected) == len(input.itemIds) and selected <= parts.keys(), 422, "Select valid dishes once.")
                    require(not selected.intersection(claimed), 409, "A selected dish is already covered by a payment.")
                    require(input.amount == sum(parts[key] for key in selected), 422, "Amount must match the selected dishes.")
                require(input.amount <= balance and (input.amount > 0 or totals["total"] == 0 and not order["payments"]), 422, "Payment exceeds the balance or is zero.")
                tendered = input.amount if input.tendered is None else input.tendered
                require(input.method != "cash" or tendered >= input.amount, 422, "Cash tendered is less than the payment amount.")
                if not billing:
                    order["billing"] = dict(totals=totals, reason=reason, gstin=input.gstin, approvedBy=approved_by)
                    if guest:
                        order["billing"]["guestId"] = guest["id"]
                        loyalty.reserve(state, order, guest, input.loyaltyPoints)
                    if totals["discount"]:
                        audit(state, user["name"], f"{order_code(order)} discount", f"{reason} · Approved by {approved_by or user['name']}")
                entry = dict(id=uid(), method=input.method, amount=input.amount, itemIds=input.itemIds, change=tendered - input.amount if input.method == "cash" else 0,
                             status="confirmed" if input.method == "cash" else "pending", at=now())
                order["payments"].append(entry)
                if order["tableId"]:
                    get_table(state, order["tableId"])["status"] = "billing"
                audit(state, user["name"], f"{input.method.upper()} payment {entry['status']}", order_code(order), "billing")
                return dict(payment=entry, totals=totals)
            return idem(state, request, user["id"], record)

    @api.post("/billing/{order_id}/payment/{payment_id}/simulate")
    def payment_result(order_id: str, payment_id: str, input: m.PaymentResult, request: Request):
        with change(request, "pay") as (state, user):
            order = get_order(state, order_id)
            payment = lookup(order["payments"], payment_id, "Payment not found.")
            require(request.client.host in IP_LOCAL, 403, "Simulation is local only.")
            partners.simulate(state, "payment", user["name"], order_id=order_id, payment_id=payment_id,
                              amount_paise=payment["amount"], status=input.outcome)
            return dict(payment=payment)

    @api.post("/billing/{order_id}/finalize")
    def finalize_bill(order_id: str, request: Request):
        with change(request, "pay") as (state, user):
            order = get_order(state, order_id)
            if order.get("billId"):
                return lookup(state["bills"], order["billId"], "Bill not found.")
            require(order.get("billing"), 409, "Record a payment first.")
            totals = order["billing"]["totals"]
            payments = [entry for entry in order["payments"] if entry["status"] == "confirmed"]
            require(payments and sum(entry["amount"] for entry in payments) == totals["total"], 409, "Wait for all payments to be confirmed.")
            require(not any(item.get("voidAck") is False for item in order["items"]), 409, "Wait for the kitchen to acknowledge the void.")
            require(all(item["status"] in ("served", "ready") for item in active_items(order["items"])),
                    409, "Wait for the kitchen to finish before finalizing.")
            bill = dict(id=uid(), number=next_bill_number(state, india_day()), outletId=user["outletId"],
                        gstin=order["billing"].get("gstin", ""), reason=order["billing"]["reason"],
                        orderId=order_id, **select_fields(order, "channel tableId items"), **totals, payments=payments, status="paid", created=now())
            state["bills"].append(bill)
            order.update(status="paid", billId=bill["id"])
            loyalty.finalize_points(state, order, totals["taxable"])
            reduce_stock(state, order)
            if order["tableId"]:
                get_table(state, order["tableId"]).update(status="cleaning", since=now())
                for row in state["reservations"]:
                    if row["tableId"] == order["tableId"] and row["status"] == "seated":
                        row["status"] = "completed"
            audit(state, user["name"], f"{bill['number']} paid", "Bill finalized", "billing")
            return bill

    @api.post("/menu/{dish_id}/availability")
    def availability(dish_id: str, input: m.Availability, request: Request):
        with change(request, "availability") as (state, user):
            dish = lookup(state["menu"], dish_id, "Dish not found.")
            dish["soldOut"] = input.soldOut
            audit(state, user["name"], dish["name"] + (" sold out" if input.soldOut else " available"))
            return {"ok": True}

    @api.post("/menu/publish")
    def publish_dish(input: m.Dish, request: Request):
        with change(request, "menu") as (state, user):
            require(input.recipe.keys() <= {entry["id"] for entry in state["ingredients"]}, 422, "Recipe uses an unknown ingredient.")
            require(not input.spiceRequired or {"less-spicy", "medium", "extra-spicy"}.intersection(input.options),
                    422, "Add a spice choice before requiring one.")
            fields = input.model_dump(exclude={"id", "version", "publishTo"})
            fields["publishedAt"] = now()
            require(not input.publishTo or user["role"] == "owner", 403, "Only the owner can publish to other outlets.")
            require(set(input.publishTo) <= set(state["branches"]), 422, "Choose existing target outlets.")
            if input.id:
                dish = lookup(state["menu"], input.id, "Dish not found.")
                require(input.version in (None, dish["version"]), 409, f"Menu version {dish['version']} was published. Reopen the dish to review changes.")
                state["menuHistory"].append(dict(dish))
                dish.update(fields, version=dish["version"] + 1)
            else:
                dish = dict(**fields, id=uid(), version=1, soldOut=False)
                state["menu"].append(dish)
            for target in sorted(set(input.publishTo) - {state["outlet"]["id"]}):
                branch = state["branches"][target]
                require(input.recipe.keys() <= {entry["id"] for entry in branch["ingredients"]}, 422, "A target outlet is missing a recipe ingredient.")
                copy = next((entry for entry in branch["menu"] if entry["id"] == dish["id"]), None)
                if copy is None:
                    branch["menu"].append(dict(dish, soldOut=False, version=1))
                else:
                    branch["menuHistory"].append(dict(copy))
                    copy.update(fields, version=copy["version"] + 1)
                audit(branch, user["name"], f"{input.name} published", "Updated from the central menu")
            audit(state, user["name"], f"{input.name} published", "Price and recipe snapshot updated")
            return {"ok": True}

    @api.post("/inventory/{ingredient_id}")
    def inventory(ingredient_id: str, input: m.StockAction, request: Request):
        with change(request, "stock") as (state, user):
            ingredient = lookup(state["ingredients"], ingredient_id, "Ingredient not found.")
            expected = sum(entry["qty"] for entry in ingredient["movements"])
            if input.action == "count":
                ingredient.setdefault("counts", []).append(dict(expected=expected, qty=input.qty, reason=input.reason,
                                                              at=now(), by=user["name"]))
                ingredient.update(counted=input.qty, countExpected=expected)
            elif input.action == "correct":
                require(user["role"] in ("owner", "manager") and ingredient.get("counted") is not None, 403, "A manager must approve the recorded count.")
                qty = ingredient["counted"] - ingredient.get("countExpected", expected)
                ingredient["movements"].append(dict(qty=qty, at=now(), reason=f"Count correction · {input.reason}"))
                ingredient["countExpected"] = ingredient["counted"]
            else:
                require(input.qty > 0, 422, "Enter a quantity greater than zero.")
                qty = -input.qty if input.action == "waste" else input.qty
                if input.expiry:
                    check_date(input.expiry)
                    require(input.action == "receive" and input.expiry >= india_day(), 422, "Choose a current or future expiry for this receipt.")
                ingredient["movements"].append(dict(qty=qty, at=now(), reason=input.reason, expiry=input.expiry))
            audit(state, user["name"], f"{ingredient['name']} · {input.action}", input.reason)
            return {"ok": True}

    @api.get("/public/menu")
    @api.get("/public/outlets/{slug}/menu")
    def public_menu():
        state = store.read()
        outlet = {key: value for key, value in state["outlet"].items() if key != "pooling"}
        config = state["outlet"].get("pooling") or {}
        return dict(outlet=dict(outlet, direct=accepting_orders(outlet)),
                    poolZones=config["zones"] if config.get("enabled") else [],
                    menu=list(map(safe_menu, state["menu"])), modifiers=MODIFIERS)

    @api.post("/public/quote")
    @api.post("/public/outlets/{slug}/quote")
    def public_quote(input: m.DirectQuote):
        amounts = quote(store.read(), input)
        amounts.pop("items")
        amounts["lines"] = [
            dict(name="food", amount=amounts["subtotal"], to="restaurant"),
            dict(name="gst_food", amount=amounts["cgst"] + amounts["sgst"], to="tax"),
            dict(name="delivery", amount=amounts["delivery"], to="delivery_partner"),
            dict(name="dinely_fee", amount=amounts["dinerFee"], to="platform"),
        ]
        amounts["currency"] = "INR"
        return amounts

    @api.post("/public/assistant", response_model=m.Suggestion)
    @api.post("/public/outlets/{slug}/assistant", response_model=m.Suggestion)
    def public_assistant(input: m.AssistantText, request: Request):
        throttle(request, "assistant", 10, 60000)
        state = store.read()
        try:
            result = m.Suggestion.model_validate(suggest(state, input.text))
            priced_items(state, result.items)
            return result
        except (HTTPException, ValidationError, ValueError) as error:
            raise HTTPException(503, "Could not validate a suggestion. Choose dishes from the menu.") from error

    @api.post("/public/orders")
    @api.post("/public/outlets/{slug}/orders")
    def checkout(input: m.Checkout, request: Request):
        require(not request.headers.get("authorization"), 403, "Checkout requires the diner on the restaurant page.")
        throttle(request, "checkout", 30, 60000)
        with store.write() as state:
            def place():
                require(input.fulfilment == "pickup" or len(input.address) >= 5, 422, "Enter an address for delivery.")
                amounts = quote(state, input)
                require(input.total == amounts["total"], 409, "The total changed. Review your cart and try again.")
                if input.approvalId:
                    assistant_access.verify_checkout(state, input, amounts)
                config = state["outlet"].get("pooling") or {}
                if input.poolZone:
                    require(input.fulfilment == "delivery" and config.get("enabled") and input.poolZone in config["zones"],
                            422, "Shared delivery is unavailable in this area.")
                reference = token_urlsafe(24)
                paid = dict(id=uid(), amount=amounts["total"], method="online", status="confirmed", at=now())
                order = dict(id=uid(), number=state["nextOrder"], outletId=state["outlet"]["id"], tableId=None,
                             channel="direct", status="awaiting", created=now(), fulfilment=input.fulfilment,
                             quote=amounts, items=amounts["items"], payments=[paid], tracking=reference, alert="")
                if input.poolZone:
                    order["poolZone"] = input.poolZone
                if input.guestToken:
                    guest = loyalty.verified_guest(state, input.guestToken)
                    require(loyalty.consent(guest, "points"), 422, "Enable points consent before attaching your guest account.")
                    order["guestId"] = guest["id"]
                state["orders"].append(order)
                state["nextOrder"] += 1
                audit(state, "Direct checkout", f"{order_code(order)} placed", "Prepaid online order awaiting acceptance", "order")
                return dict(tracking=reference, order=public_order(state, order))
            scope = "approval:" + assistant_access.digest(input.approvalToken) if input.approvalId else "public"
            return idem(state, request, scope, place)

    @api.get("/public/orders/{tracking}")
    def track(tracking: str):
        state = store.read()
        return public_order(state, get_tracking(state, tracking))

    @api.post("/public/orders/{tracking}/issue")
    def report_issue(tracking: str, input: m.Issue):
        with store.write() as state:
            order = get_tracking(state, tracking)
            require(order["status"] in ("delivered", "collected"), 409, "A delivered order is required.")
            require(not order.get("issue") and any(item["itemId"] == input.item for item in order["items"]), 409, "An issue was already reported or the dish is unavailable.")
            order["issue"] = dict(**input.model_dump(), at=now())
            audit(state, "Diner", f"{order_code(order)} issue reported", "Waiting for restaurant review", "order")
            return public_order(state, order)

    @api.post("/refunds")
    def start_refund(input: m.Refund, request: Request):
        with change(request, "refunds") as (state, user):
            order = get_order(state, input.orderId)
            limit = dict(owner=float("inf"), manager=200000, cashier=20000).get(user["role"], 0)
            require(input.amount <= limit, 403, "This refund amount requires a higher approval level.")
            require(order["channel"] == "direct" and order["status"] in ("delivered", "collected"), 422, "Select a completed direct order.")
            def refund():
                previous = [entry for entry in state["refunds"] if entry["orderId"] == order["id"]]
                remaining = order["quote"]["total"] - sum(entry["amount"] for entry in previous)
                require(input.amount <= remaining, 422, f"Maximum refundable amount is ₹{remaining / 100:.2f}.")
                if input.itemId:
                    totals = order["quote"]
                    food_total = totals["taxable"] + totals["cgst"] + totals["sgst"]
                    parts = item_shares(order["items"], dict(totals, total=food_total))
                    require(parts.get(input.itemId) == input.amount, 422, "Use the dish amount including GST.")
                    require(not any(entry.get("itemId") == input.itemId for entry in previous), 409, "This dish was already refunded.")
                entry = refund_record(state, order, input.amount, input.reason, user["name"], "started")
                entry["itemId"] = input.itemId
                if order["payments"]:
                    entry["paymentId"] = order["payments"][0]["id"]
                audit(state, user["name"], f"{entry['ref']} started", input.reason, "billing")
                return entry
            return idem(state, request, user["id"], refund)

    @api.post("/refunds/{reference}/complete")
    def complete_refund(reference: str, request: Request):
        with change(request, "refunds") as (state, user):
            require(user["role"] in RULES["pay"] and demo and request.client.host in IP_LOCAL, 403, "Mock refund confirmation is restricted.")
            entry = lookup(state["refunds"], reference, "Refund not found.", key="ref")
            if entry["status"] == "started":
                entry["status"] = "completed"
                loyalty.reverse_refund(state, get_order(state, entry["orderId"]), entry)
                audit(state, user["name"], f"{reference} completed", "Simulated payment partner confirmation", "billing")
            return entry

    @api.post("/settlements/import")
    def import_settlement(input: m.SettlementImport, request: Request):
        with change(request, "finance") as (state, user):
            raw = SAMPLE_CSV if input.sample else input.csv
            digest = fingerprint(raw.replace("\r\n", "\n").strip())
            prior = next((entry for entry in state["settlements"] if entry["fingerprint"] == digest), None)
            if prior:
                return prior
            entry = dict(reconcile(state, raw, input.sample), fingerprint=digest)
            entry["events"].append(dict(at=now(), by=user["name"], note="Settlement imported"))
            state["settlements"].insert(0, entry)
            audit(state, user["name"], "Settlement imported", f"{len(entry['proof'])} discrepancies found")
            return entry

    @api.post("/settlements/{settlement_id}/action")
    def settlement_action(settlement_id: str, input: m.SettlementAction, request: Request):
        with change(request, "finance") as (state, user):
            entry = lookup(state["settlements"], settlement_id, "Settlement not found.")
            require(entry["status"] in ("open", "sent"), 409, "This settlement has no open exception.")
            if input.action == "corrected":
                require(entry["difference"] < 0 and input.amount == -entry["difference"], 422, "Record the exact correction received before closing.")
            if input.action == "accepted":
                require(user["role"] == "owner" or abs(entry["difference"]) <= 100, 403, "An owner must accept a difference above ₹1.")
            entry["status"] = "sent" if input.action == "sent" else "closed"
            entry["events"].insert(0, dict(**input.model_dump(), at=now(), by=user["name"]))
            audit(state, user["name"], f"Settlement · {input.action}", input.note)
            return entry

    @api.get("/reports")
    def reports(request: Request, day: str | None = None):
        state = store.read()
        permit(state, request, "finance")
        require(not day or re.fullmatch(r"\d{4}-\d{2}-\d{2}", day), 422, "Choose a reporting date.")
        return day_report(state, day)

    @api.post("/reports/close")
    def close_day(input: m.DayClose, request: Request):
        with change(request, "finance") as (state, user):
            require(user["role"] == "owner", 403, "Only the owner can close the day.")
            require(all(entry["day"] != input.day for entry in state["reports"]), 409, "The day is already closed.")
            expected = day_report(state, input.day)["cash"]
            difference = input.counted - expected
            require(abs(difference) <= 20000 or input.note, 422, "Add a reason for a cash difference above ₹200.")
            entry = dict(**input.model_dump(), expected=expected, difference=difference, by=user["name"], at=now())
            state["reports"].append(entry)
            audit(state, user["name"], f"{input.day} closed", "Cash count recorded", "billing")
            return entry

    @api.post("/settings/outlet")
    def outlet_settings(input: m.OutletSettings, request: Request):
        with change(request, "settings") as (state, user):
            require(user["role"] == "owner", 403, "Only the owner can change outlet fees and tax.")
            if input.licenceExpiry:
                check_date(input.licenceExpiry)
            state["settingsHistory"].append(dict(state["outlet"], replacedAt=now()))
            state["outlet"].update(input.model_dump(), version=state["outlet"].get("version", 1) + 1)
            audit(state, user["name"], "Outlet settings updated", state["outlet"]["area"])
            return {"ok": True}

    @api.post("/settings/staff")
    def add_staff(input: m.StaffInput, request: Request):
        with change(request, "settings") as (state, user):
            require(user["role"] == "owner" or input.role not in ("owner", "manager"), 403, "Only the owner can add managers and owners.")
            require(input.pin not in ("0000", "1234"), 422, "Choose a less common PIN.")
            require(not any(entry["email"] == input.email.lower() for entry in state["staff"]), 409, "This email is already in use.")
            employee = dict(id=uid(), name=input.name, email=input.email.lower(), role=input.role, outletId=state["outlet"]["id"], active=True,
                            passwordHash=HASHER.hash(input.password), pinHash=HASHER.hash(input.pin))
            state["staff"].append(employee)
            audit(state, user["name"], f"{input.name} granted access", ROLES[input.role])
            return profile(employee)

    @api.post("/settings/staff/{staff_id}/action")
    def staff_action(staff_id: str, input: m.StaffAction, request: Request):
        with change(request, "settings") as (state, user):
            staff = lookup(state["staff"], staff_id, "Staff member not found.")
            require(user["role"] == "owner" or staff["role"] not in ("owner", "manager"), 403, "Only the owner can manage this account.")
            require(user["role"] == "owner" or staff["outletId"] == user["outletId"], 404, "Staff member not found.")
            require(user["role"] == "owner" or not any(row["staff"] == staff_id and row["outlet"] != user["outletId"]
                    for row in state["assignments"]), 403, "Ask the owner to manage a staff member with another outlet assignment.")
            if input.action == "end":
                require(staff["role"] != "owner" or not staff["active"] or sum(entry["role"] == "owner" and entry["active"] for entry in state["staff"]) > 1, 409, "At least one owner must remain active.")
                staff["active"] = False
            elif input.action == "restore":
                staff["active"] = True
            state["sessions"] = [entry for entry in state["sessions"] if entry["userId"] != staff_id]
            audit(state, user["name"], f"{staff['name']} · {input.action}", "Staff access change")
            return {"ok": True}

    @api.post("/settings/device")
    def register_device(input: m.Device, request: Request, response: Response):
        with change(request, "settings") as (state, user):
            token = token_urlsafe(32)
            prior = fingerprint(request.cookies.get("dd_device", ""))
            for device in state["devices"]:
                if device["id"] == prior:
                    device["active"] = False
            state["devices"].append(dict(id=fingerprint(token), name=input.name, at=now(), active=True, outletId=user["outletId"]))
            response.set_cookie("dd_device", token, max_age=31536000, secure=request.url.scheme == "https", **COOKIE)
            audit(state, user["name"], "Device registered", input.name)
            return {"ok": True}

    @api.post("/settings/device/{device_id}/block")
    def block_device(device_id: str, request: Request):
        with change(request, "settings") as (state, user):
            device = lookup(state["devices"], device_id, "Device not found.")
            require(device["outletId"] == user["outletId"], 404, "Device not found.")
            device["active"] = False
            state["sessions"] = [entry for entry in state["sessions"] if entry.get("device") != device_id]
            audit(state, user["name"], "Device blocked", device["name"])
            return {"ok": True}

    commercial.register(api, store, permit, change, throttle, idem, lambda request: demo and request.client.host in IP_LOCAL)
    advanced.register(api, store, permit, change, throttle, idem, partners, lambda request: demo and request.client.host in IP_LOCAL)
    app.include_router(api, prefix="/api/v1")
    app.include_router(api, prefix="/api", include_in_schema=False)

    # Static files share the API origin in the local demo build.
    build = ROOT / "dist"
    if (build / "index.html").exists():
        app.mount("/assets", StaticFiles(directory=build / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def frontend(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "This endpoint does not exist.")
        if path == "masala-junction.webp":
            return FileResponse(ROOT / "public" / path)
        index = build / "index.html"
        require(index.exists(), 503, "Run npm run build, or open the Vite development server.")
        return FileResponse(index)

    return app


app = create_app()


