from datetime import datetime
from hashlib import sha256

from .domain import IST, require
from .store import now

DAY = 86_400_000
YEAR = 365 * DAY
PURPOSES = ("points", "news", "calls")


def consent(guest, purpose):
    return next((entry["granted"] for entry in reversed(guest["consents"]) if entry["purpose"] == purpose), False)


def point_lots(guest):
    lots = []
    for row in guest["ledger"]:
        stamp = row["at"]
        if row["points"] > 0:
            lots.append([row["points"], stamp + YEAR])
        else:
            owed = -row["points"]
            for lot in lots:
                if lot[1] <= stamp:
                    continue
                debit = min(lot[0], owed)
                lot[0] -= debit
                owed -= debit
    return lots


def balance(guest, at=None):
    at = now() if at is None else at
    return sum(points for points, expiry in point_lots(guest) if expiry > at)


def available(state, guest):
    holds = state["loyalty"].get("holds", {})
    return max(0, balance(guest) - sum(row["points"] for row in holds.values() if row["guestId"] == guest["id"]))


def guest_view(guest):
    at = now()
    expiring = [dict(points=points, expiry=expiry) for points, expiry in point_lots(guest) if points and at < expiry <= at + 30 * DAY]
    return dict(id=guest["id"], name=guest["name"], balance=balance(guest), ledger=guest["ledger"],
                reservations=guest.get("reservations", []), consents={purpose: consent(guest, purpose) for purpose in PURPOSES},
                consentHistory=guest["consents"], inbox=guest["inbox"], expiring=expiring)


def verified_guest(state, token):
    digest = sha256(token.encode()).hexdigest()
    guest = next((row for row in state["loyalty"]["guests"].values()
                  if row["token"] == digest and row["tokenUntil"] > now()), None)
    require(guest, 401, "Verify your phone to continue.")
    return guest


def apply_consent(guest, choices):
    for purpose, granted in choices.items():
        guest["consents"].append(dict(purpose=purpose, granted=granted, textVersion="consent-1", at=now()))


def find_guest(state, guest_id):
    guest = state["loyalty"]["guests"].get(guest_id)
    require(guest and consent(guest, "points"), 422, "Use a verified guest with points consent.")
    return guest


def record_points(state, guest, order_id, kind, points):
    if not points or any(row["orderId"] == order_id and row["kind"] == kind for row in guest["ledger"]):
        return
    guest["ledger"].append(dict(orderId=order_id, kind=kind, points=points, at=now(), outletId=state["outlet"]["id"]))


def finalize_points(state, order, taxable, *, program=None):
    details = order.get("billing") or {}
    program = state["loyalty"] if program is None else program
    guest = program["guests"].get(details.get("guestId") or order.get("guestId"))
    hold = program.setdefault("holds", {}).pop(order["id"], None)
    if guest and hold:
        record_points(state, guest, order["id"], "redeem", -hold["points"])
    if guest and consent(guest, "points"):
        record_points(state, guest, order["id"], "earn", taxable // 2000)


def reserve(state, order, guest, points):
    if points:
        require(available(state, guest) >= points, 422, "The guest does not have enough points.")
        state["loyalty"].setdefault("holds", {})[order["id"]] = dict(guestId=guest["id"], points=points)


def release_failed_payment(state, order):
    if all(entry["status"] == "failed" for entry in order["payments"]):
        if state["loyalty"].setdefault("holds", {}).pop(order["id"], None):
            order.pop("billing", None)


def reverse_refund(state, order, refund):
    guest = state["loyalty"]["guests"].get(order.get("guestId"))
    if guest is None:
        return
    earned = sum(row["points"] for row in guest["ledger"] if row["orderId"] == order["id"] and row["kind"] == "earn")
    reversal = earned * refund["amount"] // order["quote"]["total"]
    record_points(state, guest, order["id"], "refund:" + refund["ref"], -min(reversal, available(state, guest)))


def audience(state, min_visits, inactive_days, at=None):
    at = now() if at is None else at
    for guest in state["loyalty"]["guests"].values():
        completed = [row["at"] for row in guest["ledger"] if row["kind"] == "earn"]
        if not consent(guest, "news") or len(completed) < min_visits:
            continue
        if completed and max(completed) > at - inactive_days * DAY:
            continue
        if sum(row["at"] > at - 30 * DAY for row in guest["inbox"]) < 2:
            yield guest


def send_campaign(state, campaign, at=None):
    at = now() if at is None else at
    require(campaign["status"] == "draft", 409, "This campaign has already been sent.")
    require(10 <= datetime.fromtimestamp(at / 1000, IST).hour < 20, 409,
            "Messages can be sent between 10:00 and 20:00 IST.")
    eligible = list(audience(state, campaign["minVisits"], campaign["inactiveDays"], at))
    for guest in eligible:
        guest["inbox"].append(dict(campaignId=campaign["id"], text=campaign["text"], at=at,
                                   unsubscribe="/guest"))
    campaign.update(status="sent", sentAt=at, delivered=len(eligible))
    return campaign
