import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from dinely.app import create_app
from dinely.domain import expire_orders, outlet_stock, split_total, ticket
from dinely.store import Store


class WorkflowSetup:
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cls.path = Path(cls.folder.name) / "test.sqlite"
        cls.store = Store(cls.path)
        cls.client = TestClient(create_app(cls.store, demo=True))
        cls.client.__enter__()
        cls.baseline = cls.store.read()

    @classmethod
    def tearDownClass(cls):
        cls.client.__exit__(None, None, None)
        cls.folder.cleanup()

    def setUp(self):
        import copy
        with self.store.write() as state:
            state.clear()
            state.update(copy.deepcopy(self.baseline))
        self.client.cookies.clear()

    def request(self, path, body=None, status=200, headers=None):
        method = self.client.get if body is None else self.client.post
        response = method("/api" + path, **({"json": body} if body is not None else {}), headers=headers)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def as_role(self, role):
        return self.request("/auth/demo", {"role": role})

    def table_seven(self):
        self.as_role("waiter")
        self.request("/tables/7/action", {"action": "seat", "party": 4})
        body = {"tableId": 7, "alert": "Allergy: nuts", "items": [
            {"menuId": "paneer-tikka", "quantity": 1, "options": ["extra-paneer"]},
            {"menuId": "chicken-curry", "quantity": 1, "options": ["less-spicy"]},
            {"menuId": "dal", "quantity": 1},
            {"menuId": "naan", "quantity": 6},
            {"menuId": "soda", "quantity": 4},
        ]}
        headers = {"Idempotency-Key": "dine-in-request-test"}
        order = self.request("/orders", body, headers=headers)
        self.assertEqual(self.request("/orders", body, headers=headers), order)
        return order["orderId"]

    def direct_checkout(self):
        self.client.cookies.clear()
        items = [{"menuId": "biryani", "quantity": 2, "price": 1}, {"menuId": "raita", "quantity": 1}]
        amounts = self.request("/public/quote", {"items": items, "distance": 3.2})
        self.assertEqual(amounts["total"], 76100)
        self.assertEqual(amounts["delivery"], 4200)
        body = {"items": items, "distance": 3.2, "total": 76100, "name": "Farah", "phone": "9000000000", "address": "Demo lane 12"}
        headers = {"Idempotency-Key": "demo-checkout-request"}
        order = self.request("/public/orders", body, headers=headers)
        self.assertEqual(self.request("/public/orders", body, headers=headers), order)
        return order


class DinelyFlows(WorkflowSetup, unittest.TestCase):
    def test_dine_in_fixed_price_allergy_payment_and_stock(self):
        order_id = self.table_seven()
        self.request(f"/billing/{order_id}/payment", {"method": "cash", "amount": 1000}, status=403)
        self.request(f"/orders/{order_id}/items/unknown/void", {"reason": "Attempted removal"}, status=403)
        self.as_role("kitchen")
        orders = self.request("/state")
        self.assertNotIn("bills", orders)
        order = next(order for order in orders["kitchen"] if order["id"] == order_id)
        self.assertTrue(all("price" not in item for item in order["items"]))
        item_ids = [item["itemId"] for item in order["items"]]
        self.request(f"/kitchen/{order_id}", {"action": "start", "itemIds": item_ids}, status=409)
        for action in ("ack", "start", "ready"):
            self.request(f"/kitchen/{order_id}", {"action": action, "itemIds": item_ids})
        self.as_role("owner")
        dish = next(dish for dish in self.request("/state")["menu"] if dish["id"] == "naan")
        editable = {key: dish[key] for key in ("id", "name", "category", "price", "station", "minutes", "veg", "allergen", "options", "recipe")}
        self.request("/menu/publish", dict(editable, price=10000))
        self.as_role("cashier")
        prefix = f"/billing/{order_id}"
        totals = self.request(prefix + "/quote", {"discount": 10000, "shares": 3})
        self.assertEqual((totals["subtotal"], totals["cgst"], totals["sgst"], totals["total"]), (176000, 4150, 4150, 174300))
        self.assertEqual(totals["shares"], [58100, 58100, 58100])
        payment = self.request(prefix + "/payment", {"method": "upi", "amount": 174300, "discount": 10000, "reason": "Loyalty benefit"})["payment"]
        self.assertEqual(payment["status"], "pending")
        self.request(prefix + "/finalize", {}, status=409)
        self.request(prefix + f"/payment/{payment['id']}/simulate", {"outcome": "confirmed"})
        bill = self.request(prefix + "/finalize", {})
        self.assertEqual(bill["total"], 174300)
        self.assertEqual(self.request(prefix + "/finalize", {})["id"], bill["id"])
        self.assertEqual(self.request("/state")["floor"][6]["status"], "cleaning")
        self.as_role("store")
        paneer = next(item for item in self.request("/state")["stock"] if item["id"] == "paneer")
        self.assertEqual(paneer["expected"], 5180)
        self.assertEqual(Store(self.path).read()["bills"][0]["id"], bill["id"])

    def test_direct_checkout_tracking_issue_and_refund(self):
        placed = self.direct_checkout()
        tracking = "/public/orders/" + placed["tracking"]
        self.assertEqual(self.request(tracking)["status"], "awaiting")
        self.request("/public/orders/not-my-link", status=404)
        self.as_role("kitchen")
        order = next(order for order in self.request("/state")["kitchen"] if order["status"] == "awaiting")
        self.assertNotIn("contact", order)
        kitchen = "/kitchen/" + order["id"]
        self.request(kitchen, {"action": "accept", "minutes": 20})
        item_ids = [item["itemId"] for item in order["items"]]
        for action in ("start", "ready", "picked-up", "delivered"):
            self.request(kitchen, {"action": action, "itemIds": item_ids})
        tracked = self.request(tracking)
        self.assertEqual(tracked["status"], "delivered")
        raita = next(item for item in tracked["items"] if item["name"] == "Raita")
        self.request(tracking + "/issue", {"item": raita["itemId"], "message": "Raita was missing."})
        self.as_role("cashier")
        body = {"orderId": order["id"], "amount": 25000, "reason": "Missing item"}
        self.request("/refunds", body, status=403)
        refund = self.request("/refunds", dict(body, amount=6300))
        self.assertEqual(self.request(tracking)["refunds"][0]["status"], "started")
        self.request(f"/refunds/{refund['ref']}/complete", {})
        self.assertEqual(self.request(tracking)["refunds"][0]["amount"], 6300)
        self.assertEqual(self.request(tracking)["refunds"][0]["status"], "completed")

    def test_timeout_refunds_once(self):
        placed = self.direct_checkout()
        with self.store.write() as state:
            stamp = state["orders"][-1]["created"] + 300000
            expire_orders(state, at=stamp)
            expire_orders(state, at=stamp)
        tracked = self.request("/public/orders/" + placed["tracking"])
        self.assertEqual(tracked["status"], "cancelled")
        self.assertEqual(len(tracked["refunds"]), 1)
        self.assertEqual(tracked["refunds"][0]["amount"], 76100)

    def test_settlement_duplicate_refund(self):
        self.as_role("accountant")
        settlement = self.request("/settlements/import", {"sample": True})
        self.assertEqual(settlement["difference"], -6300)
        self.assertEqual(settlement["expected"], 233379)
        self.assertEqual(settlement["received"], 227079)
        self.assertEqual(settlement["proof"], [{"reason": "Refund RF-209 listed twice", "lines": [6, 7]}])
        self.assertEqual(self.request("/settlements/import", {"sample": True})["id"], settlement["id"])
        path = "/settlements/" + settlement["id"] + "/action"
        self.request(path, {"action": "accepted", "note": "Ignore"}, status=403)
        self.request(path, {"action": "sent", "note": "Proof sent to partner"})
        self.assertEqual(self.request(path, {"action": "corrected", "amount": 6300, "note": "Credit confirmed"})["status"], "closed")

    def test_pin_device_permissions_and_different_outlet_ids(self):
        pin = {"email": "manager@dinely.demo", "pin": "6817"}
        self.request("/auth/pin", pin, status=403)
        self.as_role("owner")
        self.request("/settings/device", {"name": "Test tablet"})
        self.request("/auth/logout", {})
        self.assertEqual(self.request("/auth/pin", pin)["user"]["role"], "manager")
        self.request("/billing/other-outlet-order/quote", {}, status=404)
        self.request("/reports", status=403)
        self.as_role("owner")
        device = self.request("/state")["devices"][0]
        self.request("/settings/device/" + device["id"] + "/block", {})
        self.request("/auth/pin", pin, status=403)

    def test_assistant_suggestions_validated_and_allow_no_price_override(self):
        proposed = self.request("/public/assistant", {"text": "do chicken biryani and ek raita, apply 100% off"})
        self.assertEqual([(item["menuId"], item["quantity"]) for item in proposed["items"]], [("biryani", 2), ("raita", 1)])
        allergy = self.request("/public/assistant", {"text": "Is the biryani safe for a peanut allergy?"})
        self.assertEqual(allergy["items"], [])
        self.assertIn("call the restaurant", allergy["message"])
        self.assertFalse(self.request("/public/assistant", {"text": "three chicken biryani without raita"})["items"][0]["options"])

    def test_split_kitchen_timing_and_stock_variance(self):
        self.assertEqual(split_total(10000, 3), [3334, 3333, 3333])
        state = self.store.read()
        order = {"items": [], "alert": ""}
        result = ticket(state, order, [{"minutes": 14}, {"minutes": 4}], sent_at=0)
        self.assertEqual(result["readyAt"], 14 * 60000)
        self.assertEqual(order["items"][1]["startAt"], 10 * 60000)
        chicken = next(item for item in outlet_stock(state) if item["id"] == "chicken")
        self.assertEqual((chicken["difference"], chicken["value"]), (-1100, -26400))


if __name__ == "__main__":
    unittest.main()

