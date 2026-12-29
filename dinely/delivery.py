from .domain import audit, require, uid
from .store import now

MINUTE = 60_000


class LocalDeliveryAdapter:
    """Test partner that returns a reference and takes updates through signed callbacks."""

    def __init__(self, name, arrival_minutes):
        self.name = name
        self.arrival_minutes = arrival_minutes

    def request(self, order_id, price, stamp):
        return dict(partner=self.name, reference=f"{self.name}:{order_id}:{uid()}", price=price, at=stamp)


PARTNERS = (LocalDeliveryAdapter("primary", 6), LocalDeliveryAdapter("backup", 8))


def plan(order, ready_at):
    if order["fulfilment"] != "delivery":
        return
    order["deliveryJob"] = dict(status="planned", readyAt=ready_at,
                                requestAt=ready_at - PARTNERS[0].arrival_minutes * MINUTE, attempts=[])


def needs_dispatch(order, at):
    job = order.get("deliveryJob")
    if not job or order["status"] not in ("queued", "cooking", "ready"):
        return False
    return (job["status"] == "retry" or job["status"] == "planned" and job["requestAt"] <= at
            or job["status"] == "requested" and job["attempts"][-1]["at"] + 5 * MINUTE <= at)


def dispatch(state, at):
    for order in state["orders"]:
        if not needs_dispatch(order, at):
            continue
        job = order["deliveryJob"]
        index = len(job["attempts"])
        if index >= len(PARTNERS):
            job["status"] = "needs-rider"
            audit(state, "Delivery", "No rider available", "Arrange own delivery", "order")
            continue
        adapter = PARTNERS[index]
        job["attempts"].append(adapter.request(order["id"], order["quote"]["delivery"], at))
        job["status"] = "requested"
        audit(state, "Delivery", "Backup rider requested" if index else "Rider requested", adapter.name, "order")


def apply_update(state, order, status, actor, reference):
    job = order.get("deliveryJob")
    require(job and job["attempts"], 409, "A dispatch request is required.")
    require(reference == job["attempts"][-1]["reference"], 409, "This rider request has been replaced.")
    if job["status"] == status:
        return False
    allowed = {"accepted": ("requested",), "arrived": ("accepted",), "rider-cancelled": ("accepted", "arrived", "requested")}
    require(job["status"] in allowed[status], 409, "Unexpected rider status.")
    job["status"] = status
    if status == "rider-cancelled":
        job["status"] = "retry"
        dispatch(state, now())
    audit(state, actor, "Delivery · " + status, reference, "order")
    return True
