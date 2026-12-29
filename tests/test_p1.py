import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from unittest.mock import patch

from dinely import delivery, loyalty
from dinely.domain import IST, india_day
from dinely.store import now
from test_workflows import WorkflowSetup


class CommercialTests(WorkflowSetup, unittest.TestCase):
    def create_guest(self, phone="9876500001", **consent):
        challenge = self.request("/public/guest/challenge", {"phone": phone})
        return self.request("/public/guest/verify", dict(phone=phone, code=challenge["demoCode"],
                                                          name="Rao", consents=consent))

    def add_outlet(self):
        self.as_role("owner")
        return self.request("/settings/outlets", dict(id="indiranagar", name="Masala Junction",
                            area="Indiranagar", city="Bengaluru", postalCode="560038",
                            licence="11226001001235", phone="+91 80000 00001", licenceExpiry="2099-12-31"))

    def test_T20_purchase_proposal_and_partial_receipt(self):
        self.as_role("owner")
        supplier = self.request("/suppliers", dict(name="Fresh Produce", email="supplier@example.test"))
        with self.store.write() as state:
            chicken = next(row for row in state["ingredients"] if row["id"] == "chicken")
            chicken["movements"] = [dict(qty=13100, at=now(), reason="Approved physical count")]
        self.as_role("store")
        self.request("/purchase-plans/chicken", dict(supplier=supplier["id"], daily=9000, reserve=5000,
                                                      leadDays=2, coverDays=4, pack=1000))
        proposal = self.request("/purchases")["proposals"][0]
        self.assertEqual((proposal["reorderAt"], proposal["target"], proposal["quantity"]), (23000, 41000, 28000))
        order = self.request("/purchases", dict(ingredient="chicken", quantity=proposal["quantity"]))
        path = "/purchases/" + order["id"]
        self.request(path, dict(action="approve"), status=403)
        self.as_role("owner")
        self.request(path, dict(action="approve"))
        self.as_role("store")
        received = self.request(path, dict(action="receive", quantity=10000),
                                headers={"Idempotency-Key": "p1-receipt-first"})
        self.assertEqual(received["received"], 10000)
        self.request(path, dict(action="receive", quantity=10000), headers={"Idempotency-Key": "p1-receipt-first"})
        self.assertEqual(self.request("/purchases")["proposals"][0]["incoming"], 18000)
        self.request(path, dict(action="receive", quantity=18001), status=422)
        self.assertEqual(self.request(path, dict(action="receive", quantity=18000))["status"], "received")

    def test_T21_double_booking_one_confirmation(self):
        self.as_role("waiter")
        date = (datetime.now(IST).date() + timedelta(days=1)).isoformat()
        booking = dict(date=date, time="19:45", party=4, tableIds=[7])
        with ThreadPoolExecutor(max_workers=2) as pool:
            replies = list(pool.map(lambda name: self.client.post("/api/v1/reservations/book",
                                                                  json=dict(booking, name=name)), ("Rao", "Mehta")))
        self.assertEqual(sorted(row.status_code for row in replies), [200, 409])
        conflict = next(row.json() for row in replies if row.status_code == 409)
        self.assertTrue(conflict["alternatives"])
        available = self.request(f"/tables/availability?date={date}&time=21:00&guests=4")
        self.assertNotIn(7, [row["table"] for row in available["available"]])
        later = self.request(f"/tables/availability?date={date}&time=21:15&guests=4")
        self.assertIn(7, [row["table"] for row in later["available"]])

    def test_T22_points_redeem_and_earn_on_table_seven(self):
        verified = self.create_guest(points=True)
        guest_id = verified["guest"]["id"]
        with self.store.write() as state:
            guest = state["loyalty"]["guests"][guest_id]
            loyalty.record_points(state, guest, "previous-paid-bill", "earn", 240)
        order_id = self.table_seven()
        self.as_role("kitchen")
        order = next(row for row in self.request("/state")["kitchen"] if row["id"] == order_id)
        for action in ("ack", "start", "ready"):
            self.request("/kitchen/" + order_id, dict(action=action, itemIds=[row["itemId"] for row in order["items"]]))
        self.as_role("cashier")
        path = "/billing/" + order_id
        options = dict(guestId=guest_id, loyaltyPoints=200)
        self.assertEqual(self.request(path + "/quote", options)["total"], 174300)
        self.request(path + "/payment", dict(options, method="cash", amount=174300))
        bill = self.request(path + "/finalize", {})
        self.assertEqual(self.request(path + "/finalize", {})["id"], bill["id"])
        guest = self.request("/public/guest", headers={"X-Guest-Token": verified["token"]})
        self.assertEqual(guest["balance"], 123)
        self.assertEqual([row["points"] for row in guest["ledger"]], [240, -200, 83])

    def test_T23_withdrawal_and_no_news_consent_block_delivery(self):
        points_only = self.create_guest(points=True)
        withdrawn = self.create_guest("9876500002", news=True)
        eligible = self.create_guest("9876500003", news=True)
        self.as_role("owner")
        draft = self.request("/campaigns", dict(text="Weekend lunch is available."))
        self.assertEqual(self.request("/campaigns")[0]["eligible"], 2)
        self.request("/public/guest/consent", dict(choices=dict(news=False)), headers={"X-Guest-Token": withdrawn["token"]})
        at = int(datetime.now(IST).replace(hour=11, minute=0).timestamp() * 1000)
        with patch("dinely.loyalty.now", return_value=at):
            for _ in range(3):
                campaign = self.request("/campaigns", dict(text="Book a table for Sunday."))
                sent = self.request("/campaigns/" + campaign["id"] + "/send", {})
            self.assertEqual(sent["delivered"], 0)
        for result, count in [(points_only, 0), (withdrawn, 0), (eligible, 2)]:
            guest = self.request("/public/guest", headers={"X-Guest-Token": result["token"]})
            self.assertEqual(len(guest["inbox"]), count)
        self.assertEqual(draft["status"], "draft")

    def test_outlet_isolation_access_window_and_network(self):
        branch = self.add_outlet()
        headers = {"X-Dinely-Outlet": branch["id"]}
        self.assertEqual(self.request("/state", headers=headers)["orders"], [])
        self.assertEqual(self.request("/public/network?postal=560038&q=biryani")[0]["id"], branch["id"])
        self.request("/settings/assignments", dict(staff="waiter", outlet=branch["id"], role="cashier"))
        self.as_role("waiter")
        self.assertEqual(self.request("/me")["user"]["role"], "waiter")
        self.assertEqual(self.request("/me", headers=headers)["user"]["role"], "cashier")
        self.request("/billing/table-4-demo/quote", {}, headers=headers, status=404)
        self.as_role("kitchen")
        self.request("/state", headers=headers, status=401)
        self.as_role("owner")
        self.request("/settings/assignments", dict(staff="waiter", outlet=branch["id"], role="cashier", endsAt=now() - 1))
        self.as_role("waiter")
        self.request("/state", headers=headers, status=401)

    def test_selected_outlet_menu_publish_preserves_local_availability(self):
        branch = self.add_outlet()
        outlet = {"X-Dinely-Outlet": branch["id"]}
        self.request("/menu/naan/availability", {"soldOut": True}, headers=outlet)
        dish = next(row for row in self.request("/state")["menu"] if row["id"] == "naan")
        self.request("/menu/publish", dict(dish, price=7000, publishTo=[branch["id"]]))
        selected = next(row for row in self.request("/public/outlets/indiranagar/menu")["menu"] if row["id"] == "naan")
        original = next(row for row in self.request("/public/menu")["menu"] if row["id"] == "naan")
        self.assertEqual((selected["price"], selected["soldOut"], original["soldOut"]), (7000, True, False))

    def test_ordering_assistant_evaluation(self):
        phrases = (
            "{quantity} {dish}", "please add {quantity} {dish}", "I would like {quantity} {dish}",
            "{quantity} {dish} please", "mujhe {quantity} {dish} chahiye", "pack {quantity} {dish}",
        )
        numbers = {"one": 1, "two": 2, "ek": 1, "do": 2, "teen": 3}
        dishes = {"chicken biryani": "biryani", "raita": "raita", "butter naan": "naan"}
        cases = [(pattern.format(quantity=word, dish=dish), ident, count) for pattern in phrases
                 for word, count in numbers.items() for dish, ident in dishes.items()]
        self.assertEqual(len({text for text, _, _ in cases}), 90)
        at = now()
        for index, (text, ident, count) in enumerate(cases):
            with self.subTest(text=text), patch("dinely.app.now", return_value=at + index // 10 * 61000):
                proposal = self.request("/public/assistant", dict(text=text))
                self.assertEqual([(row["menuId"], row["quantity"]) for row in proposal["items"]], [(ident, count)])
        with patch("dinely.app.now", return_value=at + 10 * 61000):
            absent = self.request("/public/assistant", {"text": "ek paneer pizza"})
            spicy = self.request("/public/assistant", {"text": "do chicken biryani, ek raita, biryani thodi spicy"})
            hindi = self.request("/public/assistant", {"text": "दो चिकन बिरयानी और एक रायता", "language": "hi"})
            kannada = self.request("/public/assistant", {"text": "ಎರಡು ಚಿಕನ್ ಬಿರಿಯಾನಿ ಮತ್ತು ಒಂದು ರಾಯ್ತಾ", "language": "kn"})
        self.assertEqual((absent["items"], len(absent["alternatives"])), ([], 3))
        self.assertEqual(spicy["items"][0]["options"], ["extra-spicy"])
        self.assertTrue(spicy["question"])
        for response in (hindi, kannada):
            self.assertEqual([(row["menuId"], row["quantity"]) for row in response["items"]], [("biryani", 2), ("raita", 1)])

    def test_delivery_schedule_retry_and_fee_history(self):
        self.direct_checkout()
        order = next(row for row in self.store.read()["orders"] if row["channel"] == "direct" and row["status"] == "awaiting")
        self.as_role("owner")
        self.request("/kitchen/" + order["id"], dict(action="accept"))
        with self.store.write() as state:
            row = next(row for row in state["orders"] if row["id"] == order["id"])
            job = row["deliveryJob"]
            self.assertEqual(job["readyAt"] - job["requestAt"], 360000)
            dispatch_at = job["requestAt"]
            delivery.dispatch(state, dispatch_at - 1)
            self.assertEqual(job["attempts"], [])
            delivery.dispatch(state, dispatch_at)
            delivery.dispatch(state, dispatch_at + 300000)
            self.assertEqual([item["partner"] for item in job["attempts"]], ["primary", "backup"])
            row.update(status="delivered", created=int(datetime(2025, 12, 31, 21, tzinfo=IST).timestamp() * 1000))
            state["outlet"]["restaurantFee"] = 1600
        invoice = self.request("/finance/fees/2025-12", {})
        self.assertEqual(invoice["total"], 1000)
        self.assertEqual(self.request("/finance/fees/2025-12"), invoice)

    def test_guest_deletion_preserves_financial_report(self):
        verified = self.create_guest(points=True)
        headers = {"X-Guest-Token": verified["token"]}
        self.as_role("owner")
        report = self.request("/reports?day=" + india_day())
        self.request("/public/guest/delete", {}, headers=headers)
        self.request("/public/guest", headers=headers, status=401)
        self.assertEqual(self.request("/reports?day=" + india_day()), report)
