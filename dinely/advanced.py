import json
import re
from datetime import timedelta
from secrets import token_urlsafe

import qrcode
from fastapi import Query, Request
from qrcode.image.svg import SvgPathImage

from . import advanced_models as m, assistant_access as access, loyalty, models, planning, pooling
from .commercial import all_outlets, outlet_summary
from .domain import (accepting_orders, audit, bill_totals, check_date, india_day, line_total, lookup, priced_items,
                     require, send_service_order, table_name)
from .store import MODIFIERS, now

QR_LIFE = 6 * 3600000


def table_menu(state, table):
    order = next((row for row in state["orders"] if row["id"] == table["orderId"]), None)
    locked = order.get("menuSnapshot", {}) if order else {}
    return [dict(locked.get(dish["id"], dish), soldOut=dish["soldOut"]) for dish in state["menu"]], order


def menu_view(menu):
    return [{key: value for key, value in row.items() if key not in ("recipe", "unitCost")} for row in menu]


def modifiers_view():
    return {key: {field: value for field, value in row.items() if field != "recipe"} for key, row in MODIFIERS.items()}


def resolve_table_link(state, token):
    entry = state["tableLinks"].get(access.digest(token))
    require(entry and entry["expiresAt"] > now(), 404, "This table link has expired or been closed.")
    table = lookup(state["floor"], entry["table"], "Table not found.")
    require(table["since"] == entry["turn"] and table["status"] in ("seated", "ready"),
            409, "This seating is over or the bill is open.")
    return table


def preview_table(state, table, input):
    _, order = table_menu(state, table)
    require(not order or not order.get("billing") and not order.get("billId"), 409, "The bill is open.")
    items = priced_items(state, input.items, order)
    tax = order.get("taxBps", state["outlet"]["taxBps"]) if order else state["outlet"]["taxBps"]
    totals = bill_totals(items, 0, tax)
    lines = [dict(name=row["name"], quantity=row["quantity"], amount=line_total(row), version=row["version"]) for row in items]
    review = access.digest(json.dumps([table["since"], input.model_dump(exclude={"review"}), totals, lines], sort_keys=True))
    return dict(totals=totals, lines=lines, review=review)


def register(api, store, permit, change, throttle, idem, partners, local_demo):
    def owner(state, request):
        user = permit(state, request, "settings")
        require(user["role"] == "owner", 403, "Only the owner can coordinate shared delivery.")
        return user

    def guest(state, request):
        return loyalty.verified_guest(state, request.headers.get("x-guest-token", ""))

    def agent(state, request, outlet=None):
        grant = access.authorize(state, request.headers.get("authorization", ""), outlet)
        throttle(request, "assistant-grant:" + grant["id"], 30, 60000, by_client=False)
        return grant

    @api.get("/planning/forecast")
    def forecast(request: Request, start: str | None = None, days: int = Query(default=7, ge=1, le=14)):
        state = store.read()
        user = permit(state, request)
        require(user["role"] in ("owner", "manager", "store"), 403, "This role cannot use planning forecasts.")
        today = check_date(india_day())
        target = check_date(start) if start is not None else today
        require(today <= target <= today + timedelta(days=30), 422, "Choose a forecast start within 30 days.")
        report = planning.forecast(state, target, days)
        if user["role"] == "store":
            for day in report:
                day.pop("staff")
        return report

    @api.get("/planning/menu")
    def engineering(request: Request, start: str | None = None, end: str | None = None):
        state = store.read()
        require(permit(state, request)["role"] in ("owner", "manager", "accountant"), 403, "This role cannot view dish margins.")
        last = check_date(end or india_day())
        first = check_date(start) if start else last - timedelta(days=29)
        require(0 <= (last - first).days <= 365, 422, "Choose a period of up to 366 days.")
        return planning.menu_engineering(state, first, last)

    @api.post("/tables/{table_id}/qr")
    def table_link(table_id: int, request: Request):
        with change(request, "floor") as (state, user):
            table = lookup(state["floor"], table_id, "Table not found.")
            require(table["status"] in ("seated", "ready") and not table.get("joinedTo"),
                    409, "Seat guests at the primary table before opening QR ordering.")
            state["tableLinks"] = {key: row for key, row in state["tableLinks"].items()
                                   if row["table"] != table_id and row["expiresAt"] > now()}
            token = token_urlsafe(24)
            expires = now() + QR_LIFE
            state["tableLinks"][access.digest(token)] = dict(table=table_id, turn=table["since"], expiresAt=expires)
            path = f"/table/{state['outlet']['id']}/{token}"
            address = str(request.base_url).rstrip("/") + path
            image = qrcode.make(address, image_factory=SvgPathImage)
            audit(state, user["name"], "Table QR issued", table_name(table_id), "table")
            return dict(path=path, svg=image.to_string(encoding="unicode"), expiresAt=expires)

    @api.post("/tables/{table_id}/qr/close")
    def close_link(table_id: int, request: Request):
        with change(request, "floor") as (state, user):
            state["tableLinks"] = {key: row for key, row in state["tableLinks"].items() if row["table"] != table_id}
            audit(state, user["name"], "Table QR closed", table_name(table_id), "table")
            return {"ok": True}

    @api.get("/public/outlets/{slug}/table-links/{token}")
    def table_link_menu(slug: str, token: str, request: Request):
        throttle(request, "table-menu", 60, 60000)
        state = store.read()
        table = resolve_table_link(state, token)
        menu, _ = table_menu(state, table)
        return dict(outlet=outlet_summary(state), table=table["id"], menu=menu_view(menu), modifiers=modifiers_view())

    @api.post("/public/outlets/{slug}/table-links/{token}/quote")
    def table_quote(slug: str, token: str, input: m.TableCart, request: Request):
        throttle(request, "table-quote", 30, 60000)
        state = store.read()
        return preview_table(state, resolve_table_link(state, token), input)

    @api.post("/public/outlets/{slug}/table-links/{token}/orders")
    def table_order(slug: str, token: str, input: m.TableOrder, request: Request):
        throttle(request, "table-order", 20, 60000)
        require(request.headers.get("idempotency-key"), 422, "An order retry key is required.")
        with store.write() as state:
            table = resolve_table_link(state, token)

            def submit():
                expected = preview_table(state, table, input)
                require(input.review == expected["review"], 409, "The cart changed. Review the new total.")
                body = models.OrderInput(tableId=table["id"], tableSince=table["since"], items=input.items, alert=input.alert)
                sent = send_service_order(state, body, "Table QR")
                return dict(kot=sent["kot"], readyAt=sent["readyAt"], table=table["id"])

            return idem(state, request, "qr:" + access.digest(token), submit)

    @api.get("/public/guest/assistant-access")
    def grants(request: Request):
        state = store.read()
        person = guest(state, request)
        return [access.grant_view(grant) for grant in state["assistantAccess"]["grants"].values() if grant["guestId"] == person["id"]]

    @api.post("/public/guest/assistant-access")
    def create_grant(input: m.Grant, request: Request):
        with store.write(all_outlets=True) as root:
            person = guest(root, request)
            require(sum(access.is_active(row, root) and row["guestId"] == person["id"]
                        for row in root["assistantAccess"]["grants"].values()) < 10, 422, "Close an active grant before adding another.")
            result = access.create(root, person, input, {row["outlet"]["id"] for row in all_outlets(root)})
            audit(root, "Guest", "Assistant access granted", input.name)
            return result

    @api.post("/public/guest/assistant-access/{grant_id}/revoke")
    def revoke_grant(grant_id: str, request: Request):
        with store.write() as state:
            person = guest(state, request)
            grant = state["assistantAccess"]["grants"].get(grant_id)
            require(grant and grant["guestId"] == person["id"], 404, "Access grant not found.")
            grant["revoked"] = True
            audit(state, "Guest", "Assistant access revoked", grant["name"])
            return access.grant_view(grant)

    @api.get("/agent/outlets")
    def find_outlets(request: Request, q: str = Query(default="", max_length=60)):
        root = store.read_root()
        grant = agent(root, request)
        return [outlet_summary(row) for row in all_outlets(root)
                if row["outlet"]["id"] in grant["outlets"] and accepting_orders(row["outlet"])
                and q.casefold() in " ".join(outlet_summary(row).values()).casefold()]

    @api.get("/agent/outlets/{slug}/menu")
    def get_menu(slug: str, request: Request):
        state = store.read()
        agent(state, request, slug)
        return dict(outlet=outlet_summary(state), menu=menu_view([row for row in state["menu"] if not row["soldOut"]]),
                    modifiers=modifiers_view())

    @api.post("/agent/outlets/{slug}/cart")
    def build_cart(slug: str, input: m.AgentCart, request: Request):
        with store.write() as state:
            grant = agent(state, request, slug)
            return access.build(state, grant, input)

    @api.post("/agent/outlets/{slug}/cart/{cart_id}/approval")
    def request_approval(slug: str, cart_id: str, request: Request):
        with store.write() as state:
            grant = agent(state, request, slug)
            draft, _ = access.check_draft(state, cart_id)
            require(draft["grantId"] == grant["id"], 404, "Cart not found.")
            require(draft["status"] in ("draft", "approval"), 409, "The diner already used this approval.")
            draft["status"] = "approval"
            return dict(path=f"/approve/{slug}/{cart_id}", expiresAt=draft["expiresAt"])

    @api.get("/public/outlets/{slug}/approvals/{cart_id}")
    def review_approval(slug: str, cart_id: str, request: Request):
        state = store.read()
        person = guest(state, request)
        draft, grant = access.check_draft(state, cart_id)
        require(grant["guestId"] == person["id"], 404, "Cart not found.")
        require(draft["status"] == "approval", 409, "This approval is unavailable.")
        return dict(outlet=outlet_summary(state), assistant=grant["name"], cart=draft["cart"],
                    terms=draft["terms"], expiresAt=draft["expiresAt"], items=menu_view(state["menu"]))

    @api.get("/delivery-pools")
    def pools(request: Request):
        root = store.read_root()
        state = store._scope(root)
        owner(state, request)
        return dict(settings=state["outlet"].get("pooling"), suggestions=pooling.candidates(root),
                    pools=list(root["deliveryPools"].values()))

    @api.post("/delivery-pools/settings")
    def settings(input: m.PoolSettings, request: Request):
        with change(request, "settings") as (state, _user):
            user = owner(state, request)
            require(not input.enabled or bool(input.zones), 422, "Add a delivery PIN code before enabling shared delivery.")
            require(all(re.fullmatch(r"[1-9]\d{5}", pin) for pin in input.zones), 422, "Use six-digit delivery PIN codes.")
            state["outlet"]["pooling"] = dict(input.model_dump(), zones=sorted(set(input.zones)))
            audit(state, user["name"], "Shared delivery settings changed")
            return state["outlet"]["pooling"]

    @api.post("/delivery-pools")
    def create_pool(input: m.PoolRequest, request: Request):
        with store.write(all_outlets=True) as root:
            user = owner(store._scope(root), request)
            pair = set(input.orders)
            row = next((entry for entry in pooling.candidates(root)
                        if {stop["orderId"] for stop in entry["stops"]} == pair), None)
            require(row, 409, "These orders can no longer share a rider.")
            return pooling.reserve(root, row, user["name"])

    @api.post("/delivery-pools/{pool_id}")
    def update_pool(pool_id: str, input: m.PoolAction, request: Request):
        with store.write(all_outlets=True) as root:
            user = owner(store._scope(root), request)
            row = root["deliveryPools"].get(pool_id)
            require(row, 404, "Shared delivery not found.")
            require(input.action == "cancel" or local_demo(request), 403, "Rider updates are simulated locally.")
            return pooling.update(root, row, input.action, user["name"], partners.simulate, input.orderId)
