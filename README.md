# Dinely

Dinely is a browser-based restaurant operations and ordering demo for Masala Junction in Koramangala. Staff and customers share one menu and kitchen queue. The application uses Python and FastAPI for the backend, SQLite for persistent data, and React and CSS for the browser interface.

## Start locally

Use Python 3.11 or newer and Node.js 20.19 or newer.

```sh
python -m pip install -r requirements.txt
npm ci
npm run build
npm start
```

Open [the staff workspace](http://127.0.0.1:5173) or [the public ordering page](http://127.0.0.1:5173/shop). The local workspace opens as the demo owner. Use the profile menu to switch to the manager, waiter, cashier, kitchen, store keeper, or accountant. For password sign-in, demo addresses follow the pattern `owner@dinely.demo` and share the password `DinelyDemo!`. For manager approval in the demo, use PIN `6817`. PIN sign-in works only after registering the browser in **Settings → Devices**.

The first run seeds 18 tables, 30 dishes, recipes, staff roles, sample tickets and reservations. To initialize the database explicitly, run `python -m dinely.store`. Data is saved to `data/dinely.sqlite`. Set `DINELY_DB` to a different file path before starting the server to create a separate demo.

For frontend development, run `python -m uvicorn dinely.app:app --reload` in one terminal, then `npm run dev` in another. The Vite server proxies API calls to port 8000.

## Demo workflows

### Table 7

1. As the owner or waiter, select the reserved **Table 07** and seat four guests.
2. Add one Paneer Tikka with Extra paneer, one Punjabi Chicken Curry with Less spicy, one Dal Makhani, six Butter Naan and four Masala Soda. Add the note **Allergy: nuts** and send the order. For the case study, Punjabi Chicken Curry represents the same-price substitution after a staff conversation about allergens.
3. From **Kitchen display**, acknowledge the note on each station ticket, start the dishes, then mark them ready. The pass updates once all dishes are ready.
4. As owner or cashier, open the bill and enter a ₹100 discount with reason **Loyalty benefit**. The total is ₹1,743.00, with ₹41.50 each for CGST and SGST. Choose UPI, record payment, simulate partner confirmation and finalize. The receipt is printable, the table moves to Cleaning, and ingredient quantities update by recipe.

### Direct delivery

1. Open the public page and enter **two chicken biryani and a raita** in the ordering assistant, or add the dishes from the menu.
2. Keep delivery at 3.2 km. The checkout shows ₹680.00 for food, ₹34.00 in food tax, ₹42.00 for delivery and a ₹5.00 diner fee. Use sample contact details and simulate payment of ₹761.00.
3. In **Kitchen display**, accept the online order, start the station tickets and mark them ready. At the pass, simulate rider pickup and then mark it delivered. Follow the status on the order link.
4. From the order link, report missing raita. In **Settlements → Refunds** as owner, or **Refunds** as cashier, record a ₹63.00 refund and simulate its completion.

### Settlement exception

Open **Settlements → Load sample**. The sample ledger expects ₹2,333.79 and received ₹2,270.79, a ₹63.00 shortfall. The proof identifies both lines for refund RF-209. Export the CSV, mark the proof as sent and record the ₹63.00 correction to close the exception. For a custom import, use the header `type,id,amount` and the types `payment`, `fee`, `refund` and `payout`.

## P1 workflows

- **Reservations.** In the staff workspace, open **Reservations** or choose **New reservation** on the floor. Choose a date, time and party size. Guests can book from the restaurant page after verifying a demo phone number. The booking screen offers the smallest available table first and suggests other tables or slots if another guest books first. **Outlets** controls opening hours, joined tables and busy-hour walk-in capacity.
- **Purchases.** An owner or manager can add a supplier in **Purchases**. Set usage per day, lead time, reserve and pack size in the units shown for the ingredient. Request the proposed quantity, approve it as a manager, then record one or more receipts against the order. Supplier orders appear in the local outbox.
- **Outlets.** Add an outlet with a sample licence and PIN code. The owner can assign a team member a branch role and an access schedule. Switch using the **Outlets** screen or profile menu. Publish menu changes to selected outlets from the main outlet's menu editor. Table plans, orders, billing, stock and purchases are tracked per outlet.
- **Guest program.** Create a guest profile at [the guest account page](http://127.0.0.1:5173/guest) with the local verification code and choose each consent separately. Copy the guest ID into the bill to earn or redeem points. Guests can change consent, review their inbox, export their data or delete the profile. Owners can draft and approve campaigns during the configured delivery hours.
- **Network and finance.** Add an outlet to make it searchable at [the restaurant directory](http://127.0.0.1:5173/network). **Flat-fee invoices** lists the stored fees charged on completed direct orders. Select a closed month to issue a statement and print it. The kitchen can print individual tickets, and billing can print receipts.
- **Delivery and language.** The delivery planner creates a rider request six minutes before the planned ready time. It requests the second test partner after five minutes without acceptance. Use **Deliveries** to follow the attempts. The staff profile and public navigation offer English, Hindi and Kannada for common labels and actions.

## Verification

```sh
python -m pip install -r requirements-dev.txt
npm run test:p0
```

The full run builds the UI, runs the Python tests and launches an isolated browser session with a temporary database. It uses Chrome on Windows. If Chrome is elsewhere, set `CHROME_PATH` or run `npx playwright install chromium` once. Port 5189 can be changed with `DINELY_TEST_PORT`. Allow about six minutes for the two-minute kitchen disconnect and five-minute automatic cancellation, which run concurrently.

For quick checks, use `npm test` for the [19 numbered P0 scenarios](tests/test_p0.py) and additional regressions and workflows. Run `npm run build` followed by `npm run test:browser` to check the staff and ordering screens at 390, 768 and 1440 pixels, Table 7, split payments, settlement and a short disconnect. The server exposes [interactive API docs](http://127.0.0.1:5173/api/docs).

The local payment and delivery simulators exercise signed events. To supply your own test events, set `DINELY_PAYMENT_SECRET` and `DINELY_DELIVERY_SECRET` before starting the server. POST to `/api/v1/integrations/payment-events` or `/api/v1/integrations/delivery-events` with the Unix time in seconds in `X-Timestamp`. Set `X-Signature` to the lowercase hex HMAC-SHA256 of the timestamp, a period and the exact JSON bytes using that partner's secret. For an added outlet, send its identifier in `X-Dinely-Outlet`. See [the event tests](tests/test_p0.py) for replay and rejection examples.

Run `npm run test:p1` for the build, Python suite, P1 browser workflows and T-24. T-24 submits 60 orders at ten-second intervals and measures elapsed time from order submission to ticket rendering in Chrome. Its threshold is a 95th-percentile latency of one second. Allow about 11 minutes. The four other numbered P1 tests run in the Python suite.

## P2 workflows

- **Demand forecast.** Select a date and horizon in the staff workspace. The projection uses up to eight weeks of completed sales, preferring the same weekday. Future reservations provide a lower bound for expected covers. Staff numbers are hourly recommendations based on the estimated orders and covers. When sales history is sparse, the screen shows when it uses recent days, purchase plans or reservations.
- **Menu engineering.** Choose a completed sales period to compare portions sold and contribution per portion by menu category. Discounts are allocated across dishes, and historical food costs are read from the sale. Dishes with missing costs remain unclassified. The measure excludes overhead, partner fees and later refunds.
- **Outside assistants.** Verify a guest account, create an access grant with an outlet, a per-order maximum and an expiry, then give the one-time token to the assistant. Use `Authorization: Bearer <token>` for `GET /api/v1/agent/outlets`, `GET /api/v1/agent/outlets/{slug}/menu`, `POST /api/v1/agent/outlets/{slug}/cart` and `POST /api/v1/agent/outlets/{slug}/cart/{cart_id}/approval`. The cart uses the public quote fields `items`, `fulfilment` and `distance`. The diner signs in to open the returned approval path and completes checkout. Approvals expire after 15 minutes or earlier if the grant expires or is revoked.
- **Shared delivery.** Configure two nearby outlets with their pickup coordinates and one common delivery PIN code. Diners choose to share a rider at checkout. The owner can match orders when the kitchens are within 2 km and ready times are within ten minutes. Pickup waits for both kitchens and each delivery is completed individually. This uses the local rider simulation and retains each order's original fees.
- **Table QR ordering.** Seat a table, reopen it on the floor and choose **Table QR ordering → Generate QR link**. The QR uses the web origin visible to staff. The guest reviews the cart and sends it to the existing kitchen queue. The order goes onto the table's regular bill. Staff can rotate or close the link, and the link stops accepting orders when the bill opens or the seating changes.

Run `npm run test:p2` to build the app and run the Python and P2 Chrome suites. Section 17 of the PRD ends its numbered table at T‑24, so the [P2 acceptance tests](tests/test_p2.py) are named for the five capabilities in Section 5.3. The browser test covers table ordering through the kitchen, the planning screens, pooled delivery configuration and diner-approved assistant checkout.

## Demo scope

- The default database starts with Masala Junction in Koramangala. Additional outlets can be created through the owner workspace. The floor and kitchen use server-sent events with a periodic refresh for recovery. Unsent drafts are stored in the current tab.
- The ordering assistant matches menu text locally and returns validated suggestions for review. The demo uses Hindi and English number words and takes no model API key.
- Checkout validates sample contact fields. It does not retain or send contact details. Payments, rider handoffs and refunds use simulated events. Distances are entered manually. The illustrated tax and fee settings are configurable.
- Phone verification, campaign inbox delivery, supplier order dispatch, payments and rider updates use local simulations. Menu and guest-entered text retain their original language. The assistant matches dishes locally and validates the results. Provider credentials, production messaging and pilot readiness are separate from this build.
- The local demo relies on seeded test credentials. Use it with sample data on localhost. A customer deployment would need a production identity and payment setup, a database design for tenant isolation, monitored backups and a review of the applicable tax and privacy requirements.

## Storefront image

The built-in ImageGen tool created [the Masala Junction banner](public/masala-junction.webp). Prompt used:

> Use case: photorealistic-natural. Wide restaurant ordering website banner for the fictional Masala Junction in Bengaluru. Editorial food photograph of a North Indian meal with golden chicken biryani, small bowl of cucumber raita, tandoor paneer, and warm blistered butter naan over a dark walnut restaurant table. Natural textured food, charcoal stoneware, warm side lighting, authentic casual dinner, elevated but approachable. Landscape composition safe for wide banner crop with food clustered on the right two thirds and dark walnut negative space on left for interface overlay. No people, lettering, branding, or watermark.

