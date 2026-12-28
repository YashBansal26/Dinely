"""Shared state transitions for the demo partner and signed external callbacks."""
import hmac
import json
import re
from hashlib import sha256
from secrets import token_bytes

from fastapi import HTTPException
from pydantic import ValidationError

from . import setting
from .domain import audit, lookup, order_code, require, uid
from .models import DeliveryEvent, PaymentEvent
from .store import now


def apply_event(state, event, actor):
    order = lookup(state["orders"], event.order_id, "Order not found.")
    require(order["outletId"] == state["outlet"]["id"], 404, "Order not found.")
    if isinstance(event, PaymentEvent):
        payment = lookup(order["payments"], event.payment_id, "Payment not found.")
        require(payment["amount"] == event.amount_paise, 409, "Payment amount does not match.")
        require(payment["method"] in ("upi", "card"), 409, "A partner cannot confirm cash.")
        if payment["status"] == event.status:
            return False
        require(not order.get("billId") and payment["status"] == "pending", 409, "Payment has a final result.")
        payment.update(status=event.status, confirmedAt=now(), partnerEvent=event.event_id)
        audit(state, actor, f"Payment partner · {event.status}", order_code(order), "billing")
    else:
        require(order["channel"] == "direct", 409, "Expected a direct order.")
        if order["status"] == event.status:
            return False
        previous = "picked-up" if event.status == "delivered" else "ready"
        require(order["status"] == previous and (event.status == "collected") == (order["fulfilment"] == "pickup"),
                409, "That delivery transition is unavailable.")
        order["status"] = event.status
        audit(state, actor, f"{order_code(order)} · {event.status}", "Delivery update", "order")
    return True


class Partners:
    def __init__(self, demo):
        self.demo = demo
        self.keys = {}
        for name in ("delivery", "payment"):
            configured = setting(f"{name.upper()}_SECRET")
            if configured:
                self.keys[name] = configured.encode()
            elif demo:
                self.keys[name] = token_bytes(32)

    def receive(self, state, name, timestamp, signature, raw, actor=None):
        key = self.keys.get(name)
        require(key, 503, "Partner signing key is not configured.")
        require(re.fullmatch(r"[0-9]{10}", timestamp) and abs(now() // 1000 - int(timestamp)) <= 300,
                401, "Invalid event timestamp.")
        signed = timestamp.encode() + b"." + raw
        expected = hmac.digest(key, signed, "sha256").hex()
        require(re.fullmatch(r"[0-9a-f]{64}", signature) and hmac.compare_digest(expected, signature),
                401, "Invalid event signature.")
        schema = PaymentEvent if name == "payment" else DeliveryEvent
        try:
            event = schema.model_validate_json(raw)
        except ValidationError as exc:
            raise HTTPException(422, "Invalid partner event.") from exc
        event_key = name + ":" + event.event_id
        ledger = state["partnerEvents"]
        digest = sha256(event.model_dump_json().encode()).hexdigest()
        if event_key in ledger:
            require(ledger[event_key]["digest"] == digest, 409, "Event ID reused with different details.")
            return dict(duplicate=True, changed=False)
        changed = apply_event(state, event, actor or f"{name.title()} partner")
        ledger[event_key] = dict(at=now(), digest=digest, orderId=event.order_id, status=event.status)
        return dict(duplicate=False, changed=changed)

    def simulate(self, state, name, actor, **payload):
        require(self.demo, 403, "Partner simulation is disabled.")
        raw = json.dumps(dict(event_id=uid(), **payload)).encode()
        timestamp = str(now() // 1000)
        signature = hmac.digest(self.keys[name], timestamp.encode() + b"." + raw, "sha256").hex()
        return self.receive(state, name, timestamp, signature, raw, actor)

