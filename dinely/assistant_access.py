from hashlib import sha256
from secrets import token_urlsafe

from .domain import quote, require, uid
from .loyalty import verified_guest
from .store import now

DAY = 86_400_000
CART_TTL = 15 * 60_000


def digest(secret):
    return sha256(secret.encode()).hexdigest()


def grant_view(grant):
    return {key: value for key, value in grant.items() if key != "digest"}


def create(state, guest, input, outlet_ids):
    require(set(input.outlets) <= outlet_ids, 422, "Choose known outlets.")
    require(now() < input.expiresAt <= now() + 30 * DAY, 422, "Choose an expiry within the next 30 days.")
    token = token_urlsafe(32)
    grant = dict(id=uid(), guestId=guest["id"], **input.model_dump(), digest=digest(token), revoked=False)
    state["assistantAccess"]["grants"][grant["id"]] = grant
    return dict(grant_view(grant), token=token)


def is_active(grant, state):
    return grant and not grant["revoked"] and grant["expiresAt"] > now() and grant["guestId"] in state["loyalty"]["guests"]


def authorize(state, header, outlet=None):
    scheme, _, token = header.partition(" ")
    require(scheme.lower() == "bearer" and token and len(token) <= 128, 401, "An assistant access token is required.")
    fingerprint = digest(token)
    grant = next((row for row in state["assistantAccess"]["grants"].values() if row["digest"] == fingerprint), None)
    require(is_active(grant, state), 401, "This assistant access has expired or been withdrawn.")
    require(outlet is None or outlet in grant["outlets"], 403, "This outlet is outside the approved scope.")
    return grant


def cart_terms(state, cart):
    values = quote(state, cart)
    public = {key: values[key] for key in ("total", "subtotal", "cgst", "sgst", "delivery", "dinerFee", "feeVersion")}
    items = [
        dict(menuId=line.menuId, quantity=line.quantity, options=line.options, note=line.note, version=row["version"])
        for line, row in zip(cart.items, values["items"])
    ]
    return dict(terms=public, cart=dict(items=items, distance=cart.distance, fulfilment=cart.fulfilment))


def build(state, grant, cart):
    review = cart_terms(state, cart)
    require(review["terms"]["total"] <= grant["maxPaise"], 422, "This cart exceeds the diner's per-order limit.")
    drafts = state["assistantAccess"]["drafts"]
    for key in [key for key, row in drafts.items() if row["expiresAt"] <= now()]:
        del drafts[key]
    entry = dict(review, id=uid(), outlet=state["outlet"]["id"], grantId=grant["id"],
                 expiresAt=min(grant["expiresAt"], now() + CART_TTL), status="draft")
    drafts[entry["id"]] = entry
    return entry


def check_draft(state, draft_id):
    draft = state["assistantAccess"]["drafts"].get(draft_id)
    require(draft and draft["outlet"] == state["outlet"]["id"], 404, "Cart not found.")
    grant = state["assistantAccess"]["grants"].get(draft["grantId"])
    require(is_active(grant, state) and draft["expiresAt"] > now(), 409, "This approval has expired or been withdrawn.")
    return draft, grant


def verify_checkout(state, input, values):
    draft, grant = check_draft(state, input.approvalId)
    guest = verified_guest(state, input.approvalToken)
    require(guest["id"] == grant["guestId"], 403, "This approval belongs to another diner.")
    require(draft["status"] == "approval", 409, "This approval has already been used or is unavailable.")
    review = cart_terms(state, input)
    require(review["cart"] == draft["cart"] and review["terms"] == draft["terms"]
            and values["total"] <= grant["maxPaise"], 409, "The cart changed. Request a new approval.")
    draft["status"] = "used"
    return guest
