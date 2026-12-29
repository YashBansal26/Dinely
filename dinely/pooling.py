from itertools import combinations
from math import asin, cos, radians, sin, sqrt

from .commercial import all_outlets
from .domain import audit, lookup, require, uid
from .store import now

WINDOW = 10 * 60000
MAX_WAIT = 10 * 60000
MAX_DISTANCE = 2


def distance(a, b):
    lat1, lon1, lat2, lon2 = map(radians, (a["lat"], a["lon"], b["lat"], b["lon"]))
    arc = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 12742 * asin(sqrt(min(arc, 1)))


def candidates(root, at=None):
    at = now() if at is None else at
    eligible = []
    for state in all_outlets(root):
        outlet = state["outlet"]
        config = outlet.get("pooling")
        if not config or not config["enabled"]:
            continue
        for order in state["orders"]:
            job = order.get("deliveryJob")
            if (not job or order.get("deliveryPoolId") or order.get("poolZone") not in config["zones"]
                    or order["status"] not in ("queued", "cooking", "ready")
                    or job["status"] not in ("planned", "requested")
                    or job["readyAt"] < at - MAX_WAIT):
                continue
            eligible.append((outlet, config, order))
    result = []
    for (a, first, x), (b, second, y) in combinations(eligible, 2):
        if a["id"] == b["id"] or x["poolZone"] != y["poolZone"]:
            continue
        ready = [order["deliveryJob"]["readyAt"] for order in (x, y)]
        km = distance(first, second)
        if abs(ready[0] - ready[1]) > WINDOW or km > MAX_DISTANCE:
            continue
        stops = [
            dict(outletId=outlet["id"], restaurant=outlet["name"], area=outlet["area"], orderId=order["id"],
                 number=order["number"], status=order["status"], readyAt=order["deliveryJob"]["readyAt"])
            for outlet, order in ((a, x), (b, y))
        ]
        result.append(dict(zone=x["poolZone"], pickupKm=round(km, 2), pickupAt=max(ready), expiresAt=min(ready) + MAX_WAIT,
                           stops=sorted(stops, key=lambda stop: stop["readyAt"])))
    return sorted(result, key=lambda row: (row["pickupAt"], row["pickupKm"]))


def resolve(root, stop):
    state = next(row for row in all_outlets(root) if row["outlet"]["id"] == stop["outletId"])
    return state, lookup(state["orders"], stop["orderId"], "Order not found.")


def reserve(root, candidate, actor):
    pool = dict(candidate, id=uid(), status="planned", createdAt=now(), delivered=[])
    for stop in pool["stops"]:
        state, order = resolve(root, stop)
        order.update(deliveryPoolId=pool["id"])
        order["deliveryJob"]["status"] = "pooled"
        audit(state, actor, "Shared rider planned", pool["zone"], "order")
    root["deliveryPools"][pool["id"]] = pool
    return pool


def update(root, pool, action, actor, simulate, order_id=None):
    stops = [resolve(root, stop) for stop in pool["stops"]]
    if action == "cancel":
        require(pool["status"] == "planned", 409, "Cancel the pool before pickup.")
        for state, order in stops:
            order.pop("deliveryPoolId")
            order["deliveryJob"]["status"] = "planned"
            order["deliveryJob"]["attempts"] = []
            audit(state, actor, "Shared rider cancelled", pool["zone"], "order")
        pool["status"] = "cancelled"
    elif action == "pickup":
        require(now() < pool["expiresAt"], 409, "This shared route has expired. Replan the delivery.")
        require(pool["status"] == "planned" and all(order["status"] == "ready" for _, order in stops),
                409, "Wait for both orders to reach the pass.")
        for state, order in stops:
            simulate(state, "delivery", actor, pool_program=root["loyalty"], order_id=order["id"], status="picked-up")
        pool.update(status="in-transit", pickedUpAt=now())
    else:
        require(pool["status"] in ("in-transit", "delivered"), 409, "The shared rider has not picked up the orders.")
        selected = next(((state, order) for state, order in stops if order["id"] == order_id), None)
        require(selected, 404, "This order is not in the pool.")
        if order_id not in pool["delivered"]:
            state, order = selected
            simulate(state, "delivery", actor, pool_program=root["loyalty"], order_id=order_id, status="delivered")
            pool["delivered"].append(order_id)
        if len(pool["delivered"]) == len(stops):
            pool.update(status="delivered", deliveredAt=now())
    return pool


def expire(root, at):
    for pool in root["deliveryPools"].values():
        if pool["status"] == "planned" and at >= pool["expiresAt"]:
            update(root, pool, "cancel", "Delivery scheduler", None)
