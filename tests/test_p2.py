import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from dinely.domain import IST, india_day
from dinely.store import now
from test_workflows import WorkflowSetup


class AdvancedWorkflows(WorkflowSetup, unittest.TestCase):
    def guest(self, phone="9876520001"):
        code = self.request("/public/guest/challenge", {"phone": phone})["demoCode"]
        response = self.request("/public/guest/verify", {"phone": phone, "code": code, "name": "Suma"})
        return response["token"]

    def outlet(self):
        self.as_role("owner")
        return self.request("/settings/outlets", dict(id="indiranagar", name="Curry Leaf Kitchen",
                            area="Indiranagar", city="Bengaluru", postalCode="560038", licence="11226001001235",
                            phone="+91 80000 00001", licenceExpiry="2099-12-31"))

    def paid_fixture(self, stamp, items, discount=0):
        subtotal = sum(row["price"] * row["quantity"] for row in items)
        return dict(id=str(stamp), orderId="previous-order", outletId="koramangala", status="paid", channel="dine-in",
                    created=stamp, items=items, subtotal=subtotal, taxable=subtotal - discount)

    def test_P2_01_weekday_ingredient_forecast_and_staffing(self):
        today = datetime.now(IST).replace(hour=19, minute=0, second=0, microsecond=0)
        previous = today - timedelta(days=7)
        posted = int(previous.timestamp() * 1000)
        at = int(today.timestamp() * 1000)
        with self.store.write() as state:
            items = [dict(itemId="chicken-row", menuId="biryani", name="Chicken Biryani", price=31000,
                          quantity=8, recipe={"chicken": 180}, modifiers=[], unitCost=10000)]
            sale = self.paid_fixture(posted, items)
            state["bills"] = [sale]
            state["orders"].append(dict(id="previous-order", channel="dine-in", party=8, outletId="koramangala",
                                        created=posted, status="paid"))
            state["reservations"].append(dict(id="scheduled-party", tableId=1, party=12, name="Group",
                                              startAt=at, status="confirmed", endAt=at + 6000000, tableIds=[1]))
        self.as_role("owner")
        result = self.request(f"/planning/forecast?start={today.date()}&days=1")[0]
        demand = next(row for row in result["ingredients"] if row["id"] == "chicken")
        self.assertEqual((result["historyDays"], result["reservedCovers"], demand["expected"]), (1, 12, 2160))
        self.assertEqual((result["staff"][0]["hour"], result["staff"][0]["orders"], result["staff"][0]["waiters"]), (19, 3, 1))
        self.as_role("store")
        self.assertNotIn("staff", self.request("/planning/forecast?days=1")[0])
        self.as_role("waiter")
        self.request("/planning/forecast", status=403)

    def test_P2_02_menu_engineering_keeps_saved_costs_and_discounts(self):
        items = [
            dict(itemId=code, menuId=code, name=name, category="Rice", price=price, quantity=count,
                 modifiers=[], unitCost=cost)
            for code, name, price, count, cost in (
                ("a", "Popular", 300, 10, 100), ("b", "Special", 700, 1, 100), ("c", "Uncosted", 500, 1, None))
        ]
        with self.store.write() as state:
            state["bills"] = [self.paid_fixture(now(), items, discount=420)]
        self.as_role("accountant")
        dishes = {row["menuId"]: row for row in self.request("/planning/menu?start=" + india_day())}
        self.assertEqual(sum(row["netSales"] for row in dishes.values()), 3780)
        self.assertEqual(dishes["a"]["contribution"], 1700)
        self.assertEqual(dishes["b"]["classification"], "Puzzle")
        self.assertIsNone(dishes["c"]["contribution"])
        self.assertEqual(dishes["c"]["classification"], "Needs cost data")

    def start_access(self, cap=80000):
        token = self.guest()
        headers = {"X-Guest-Token": token}
        grant = self.request("/public/guest/assistant-access", dict(name="Test assistant", maxPaise=cap,
                             outlets=["koramangala"], expiresAt=now() + 3600000), headers=headers)
        return token, headers, grant, {"Authorization": "Bearer " + grant["token"]}

    def build_cart(self, agent, status=200):
        return self.request("/agent/outlets/koramangala/cart", dict(
            items=[dict(menuId="biryani", quantity=2), dict(menuId="raita", quantity=1)], distance=3.2),
            headers=agent, status=status)

    def test_P2_03_assistant_scope_and_single_diner_checkout(self):
        self.outlet()
        token, guest, grant, agent = self.start_access()
        self.request("/agent/outlets", status=401)
        self.assertEqual([row["id"] for row in self.request("/agent/outlets", headers=agent)], ["koramangala"])
        self.request("/agent/outlets/indiranagar/menu", headers=agent, status=403)
        self.assertNotIn("recipe", self.request("/agent/outlets/koramangala/menu", headers=agent)["menu"][0])
        draft = self.build_cart(agent)
        self.assertEqual(draft["terms"]["total"], 76100)
        path = "/public/outlets/koramangala/approvals/" + draft["id"]
        self.request(path, headers=guest, status=409)
        link = self.request("/agent/outlets/koramangala/cart/" + draft["id"] + "/approval", {}, headers=agent)
        self.assertEqual(link["path"], "/approve/koramangala/" + draft["id"])
        wrong = self.guest("9876520002")
        self.request(path, headers={"X-Guest-Token": wrong}, status=404)
        self.assertEqual(self.request(path, headers=guest)["cart"], draft["cart"])
        fields = dict(draft["cart"], name="Suma", phone="9876520001", address="Demo Street 45",
                      approvalId=draft["id"], approvalToken=token, total=76100)
        self.request("/public/orders", fields, headers=agent, status=403)
        self.request("/public/orders", dict(fields, approvalToken=wrong), status=403)
        self.request("/public/orders", dict(fields, distance=4), status=409)
        retry = {"Idempotency-Key": "p2-approved-order"}
        result = self.request("/public/orders", fields, headers=retry)
        self.assertEqual(self.request("/public/orders", fields, headers=retry), result)
        self.request("/public/orders", fields, status=409)

    def test_P2_03_budget_expiry_revocation_and_rate_limit(self):
        _, guest, grant, agent = self.start_access(75000)
        self.build_cart(agent, 422)
        for _ in range(29):
            self.request("/agent/outlets", headers=agent)
        self.request("/agent/outlets", headers=agent, status=429)
        with patch("dinely.assistant_access.now", return_value=grant["expiresAt"] + 1):
            self.request("/agent/outlets", headers=agent, status=401)
        self.request("/public/guest/assistant-access/" + grant["id"] + "/revoke", {}, headers=guest)
        self.request("/agent/outlets", headers=agent, status=401)
        self.assertNotIn("token", self.request("/public/guest/assistant-access", headers=guest)[0])

    def test_P2_04_qr_quote_submit_retry_and_close(self):
        self.as_role("waiter")
        self.request("/tables/7/qr", {}, status=409)
        self.request("/tables/7/action", {"action": "seat", "party": 4})
        first = self.request("/tables/7/qr", {})
        link = self.request("/tables/7/qr", {})
        self.assertIn("<svg", link["svg"])
        def endpoint(link):
            _, _, outlet, token = link["path"].split("/")
            return f"/public/outlets/{outlet}/table-links/{token}"
        self.client.cookies.clear()
        self.request(endpoint(first), status=404)
        path = endpoint(link)
        self.assertEqual(self.request(path)["table"], 7)
        body = dict(items=[dict(menuId="dal", quantity=2)], alert="Allergy: nuts")
        review = self.request(path + "/quote", body)
        self.assertEqual(review["totals"]["total"], 60900)
        payload = dict(body, review=review["review"])
        self.request(path + "/orders", payload, status=422)
        headers = {"Idempotency-Key": "qr-first-submission"}
        self.request(path + "/orders", dict(payload, alert="changed"), headers=headers, status=409)
        ticket = self.request(path + "/orders", payload, headers=headers)
        self.assertEqual(self.request(path + "/orders", payload, headers=headers), ticket)
        self.as_role("kitchen")
        order = next(row for row in self.request("/state")["kitchen"] if row["tableId"] == 7)
        self.assertEqual(len(order["items"]), 1)
        self.assertFalse(order["items"][0]["acknowledged"])
        self.as_role("cashier")
        self.request("/tables/7/action", {"action": "bill"})
        self.request(path, status=409)

    def test_P2_05_shared_delivery_checks_route_and_delivers_individually(self):
        self.outlet()
        primary = {"X-Dinely-Outlet": "koramangala"}
        secondary = {"X-Dinely-Outlet": "indiranagar"}
        for headers, latitude in ((primary, 12.931), (secondary, 12.937)):
            self.request("/delivery-pools/settings", dict(enabled=True, lat=latitude, lon=77.62, zones=["560034"]), headers=headers)
        orders = []
        for headers in (primary, secondary):
            fields = dict(items=[dict(menuId="dal", quantity=1)], distance=3, total=34950, poolZone="560034",
                          name="Guest", phone="9876590001", address="Local avenue 45")
            fields["total"] = self.request("/public/quote", dict(items=fields["items"], distance=3), headers=headers)["total"]
            checkout = self.request("/public/orders", fields, headers=headers)
            state = self.request("/state", headers=headers)
            order = next(record for record in state["orders"] if record["number"] == checkout["order"]["number"]
                         and record["channel"] == "direct")
            self.request("/kitchen/" + order["id"], {"action": "accept"}, headers=headers)
            orders.append((order, headers, checkout["tracking"]))
        route = self.request("/delivery-pools")["suggestions"][0]
        self.assertLess(route["pickupKm"], 2)
        self.assertNotIn("address", str(route).lower())
        ids = [row["id"] for row, _, _ in orders]
        pool = self.request("/delivery-pools", {"orders": ids})
        self.request("/delivery-pools", {"orders": ids}, status=409)
        endpoint = "/delivery-pools/" + pool["id"]
        self.request(endpoint, {"action": "pickup"}, status=409)
        for order, headers, _ in orders:
            active = next(row for row in self.request("/state", headers=headers)["kitchen"] if row["id"] == order["id"])
            for action in ("start", "ready"):
                self.request("/kitchen/" + order["id"], dict(action=action, itemIds=[row["itemId"] for row in active["items"]]), headers=headers)
            self.request("/kitchen/" + order["id"], {"action": "picked-up"}, headers=headers, status=409)
        self.assertEqual(self.request(endpoint, {"action": "pickup"})["status"], "in-transit")
        self.assertEqual(self.request(endpoint, {"action": "deliver", "orderId": ids[0]})["status"], "in-transit")
        self.assertEqual(self.request("/public/orders/" + orders[1][2])["status"], "picked-up")
        self.assertEqual(self.request(endpoint, {"action": "deliver", "orderId": ids[1]})["status"], "delivered")
        self.assertEqual(self.request("/public/orders/" + orders[1][2])["status"], "delivered")
