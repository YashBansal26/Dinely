from decimal import Decimal, ROUND_CEILING

from .domain import audit, india_day, lookup, outlet_stock, require, uid
from .store import now


def proposals(state):
    supply = state["purchasing"]
    result = []
    for stock in outlet_stock(state):
        config = supply["plans"].get(stock["id"])
        if not config:
            continue
        daily = Decimal(str(config["daily"]))
        reserve = Decimal(str(config["reserve"]))
        step = Decimal(str(config["pack"]))
        incoming = sum(Decimal(str(row["quantity"])) - Decimal(str(row["received"]))
                       for row in supply["orders"] if row["ingredient"] == stock["id"] and row["status"] == "ordered")
        available = Decimal(str(stock["usable"])) + incoming
        point = daily * config["leadDays"] + reserve
        target = daily * config["coverDays"] + reserve
        need = max(Decimal(0), target - available)
        quantity = (need / step).to_integral_value(rounding=ROUND_CEILING) * step if available < point else Decimal(0)
        result.append(dict(ingredient=stock["id"], name=stock["name"], unit=stock["unit"], supplier=config["supplier"],
                           usable=stock["usable"], incoming=float(incoming), reorderAt=float(point),
                           target=float(target), quantity=float(quantity)))
    return result


def request_order(state, ingredient, quantity, actor):
    proposal = lookup(proposals(state), ingredient, "Configure the ingredient's purchase plan first.", key="ingredient")
    require(not any(row["ingredient"] == ingredient and row["status"] == "requested"
                    for row in state["purchasing"]["orders"]), 409, "This ingredient already has a purchase awaiting approval.")
    order = dict(id=uid(), ingredient=ingredient, quantity=quantity, received=0, supplier=proposal["supplier"],
                 status="requested", created=now())
    state["purchasing"]["orders"].append(order)
    audit(state, actor, "Purchase requested", proposal["name"], "stock")
    return order


def update_order(state, order, action, actor, quantity=None, expiry=None, cost=None):
    if action in ("approve", "cancel"):
        require(order["status"] == "requested", 409, "This purchase has already been reviewed.")
        if action == "approve":
            if quantity is not None:
                order["quantity"] = quantity
            order.update(status="ordered", approvedAt=now(), approvedBy=actor)
            state["purchasing"]["outbox"].append(dict(orderId=order["id"], supplier=order["supplier"], quantity=order["quantity"], at=now()))
        else:
            order["status"] = "cancelled"
    else:
        require(order["status"] == "ordered" and quantity is not None, 409, "Approve the purchase before receiving goods.")
        remaining = Decimal(str(order["quantity"])) - Decimal(str(order["received"]))
        require(Decimal(str(quantity)) <= remaining, 422, "Receipt exceeds the remaining quantity.")
        require(not expiry or expiry >= india_day(), 422, "The batch expiry must be today or later.")
        ingredient = lookup(state["ingredients"], order["ingredient"], "Ingredient not found.")
        movement = dict(id=uid(), qty=quantity, kind="received", reason="Purchase " + order["id"],
                        at=now(), by=actor, expiry=expiry, sourceId=order["id"])
        ingredient["movements"].append(movement)
        if cost is not None:
            ingredient["cost"] = cost
        order["received"] = float(Decimal(str(order["received"])) + Decimal(str(quantity)))
        if Decimal(str(quantity)) == remaining:
            order["status"] = "received"
    audit(state, actor, "Purchase " + action, order["ingredient"], "stock")
    return order
