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

## Verification

```sh
python -m pip install -r requirements-dev.txt
npm run test:p0
```

The full run builds the UI, runs the Python tests and launches an isolated browser session with a temporary database. It uses Chrome on Windows. If Chrome is elsewhere, set `CHROME_PATH` or run `npx playwright install chromium` once. Port 5189 can be changed with `DINELY_TEST_PORT`. Allow about six minutes for the two-minute kitchen disconnect and five-minute automatic cancellation, which run concurrently.

For quick checks, use `npm test` for the [19 numbered P0 scenarios](tests/test_p0.py) and additional regressions and workflows. Run `npm run build` followed by `npm run test:browser` to check the staff and ordering screens at 390, 768 and 1440 pixels, Table 7, split payments, settlement and a short disconnect. The server exposes [interactive API docs](http://127.0.0.1:5173/api/docs).

The local payment and delivery simulators exercise signed events. To supply your own test events, set `DINELY_PAYMENT_SECRET` and `DINELY_DELIVERY_SECRET` before starting the server. POST to `/api/v1/integrations/payment-events` or `/api/v1/integrations/delivery-events` with the Unix time in seconds in `X-Timestamp`. Set `X-Signature` to the lowercase hex HMAC-SHA256 of the timestamp, a period and the exact JSON bytes using that partner's secret. See [the event tests](tests/test_p0.py) for replay and rejection examples.

## Demo scope

- One restaurant and one outlet. Reservations are held at the table level. The browser polls for live updates and retains unsent drafts in the current tab.
- The ordering assistant matches menu text locally and returns validated suggestions for review. The demo uses Hindi and English number words and takes no model API key.
- Checkout validates sample contact fields. It does not retain or send contact details. Payments, rider handoffs and refunds use simulated events. Distances are entered manually. The illustrated tax and fee settings are configurable.
- Discounts, custom amounts, equal shares, splits by dish and receipts are available. A full loyalty ledger, automated procurement, live provider connections, multi-outlet operations, device fleet management and production hosting are outside the demo.
- The local demo relies on seeded test credentials. Use it with sample data on localhost. A customer deployment would need a production identity and payment setup, a database design for tenant isolation, monitored backups and a review of the applicable tax and privacy requirements.

## Storefront image

The built-in ImageGen tool created [the Masala Junction banner](public/masala-junction.webp). Prompt used:

> Use case: photorealistic-natural. Wide restaurant ordering website banner for the fictional Masala Junction in Bengaluru. Editorial food photograph of a North Indian meal with golden chicken biryani, small bowl of cucumber raita, tandoor paneer, and warm blistered butter naan over a dark walnut restaurant table. Natural textured food, charcoal stoneware, warm side lighting, authentic casual dinner, elevated but approachable. Landscape composition safe for wide banner crop with food clustered on the right two thirds and dark walnut negative space on left for interface overlay. No people, lettering, branding, or watermark.

