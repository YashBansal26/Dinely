import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const port = process.env.DINELY_TEST_PORT ?? '5189';
const base = 'http://127.0.0.1:' + port;
const directory = await mkdtemp(join(tmpdir(), 'dinely-p0-'));
const errors = [];
const longRun = process.argv.includes('--timed');
const loadRun = process.argv.includes('--load');
const commercialRun = process.argv.includes('--commercial');
const advancedRun = process.argv.includes('--advanced');
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
const label = (page, text) => page.getByLabel(text, { exact: true });
const text = (page, name) => page.getByText(name, { exact: true });

async function post(context, path, body) {
  const response = await context.request.post(base + '/api/v1' + path, {data: body});
  assert.equal(response.status(), 200, await response.text());
  return response.json();
}

async function staff(browser, role, route, width = 1440) {
  const context = await browser.newContext({viewport: { width, height: 960 }});
  await post(context, '/auth/demo', { role });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base + '/#' + route);
  return page;
}

async function checkLayout(page, width) {
  await page.setViewportSize({width, height: 880});
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, page.url() + ' overflows at ' + width + ' by ' + overflow + 'px');
}

async function offlineKitchen(browser) {
  const kitchen = await staff(browser, 'kitchen', 'kitchen');
  const waiter = await staff(browser, 'waiter', 'floor');
  await heading(kitchen, 'Kitchen display').waitFor();
  await kitchen.context().setOffline(true);
  const start = Date.now();
  await text(kitchen, 'Reconnecting').waitFor();
  const orders = [];
  for (let index = 0; index < 3; index++) {
    orders.push(await post(waiter.context(), '/orders', {
      channel: 'takeaway', items: [{menuId: 'dal', quantity: 1}],
    }));
  }
  const duration = longRun ? 120000 : 2500;
  await delay(Math.max(0, duration - (Date.now() - start)));
  await kitchen.context().setOffline(false);
  for (const order of orders) {
    const ticket = text(kitchen, 'Curry · KOT-' + order.kot);
    await ticket.waitFor();
    assert.equal(await ticket.count(), 1);
  }
  await text(kitchen, 'Connected').waitFor();
  console.log('T-05 passed: three tickets recovered once each after ' + Math.floor((Date.now() - start) / 1000) + ' seconds offline.');
}

async function unpaidDirectTimeout(browser) {
  if (!longRun) return;
  const diner = await browser.newContext();
  const result = await post(diner, '/public/orders', {
    items: [{menuId: 'biryani', quantity: 2}, {menuId: 'raita', quantity: 1}],
    name: 'Sample diner', phone: '9000000000', address: '12 Demo Lane', distance: 3.2, total: 76100,
  });
  const page = await diner.newPage();
  await page.goto(base + '/order/' + result.tracking);
  await heading(page, 'Order DD-' + result.order.number).waitFor();
  await text(page, 'Cancelled').waitFor({timeout: 315000});
  await text(page, 'Refund completed').waitFor();
  await page.getByText(/RF-\d+ · ₹761.00/).waitFor();
  console.log('T-08 passed: a five-minute unaccepted direct order was automatically cancelled and refunded.');
}

async function saturdayLoad(browser) {
  const kitchen = await staff(browser, 'kitchen', 'kitchen');
  const waiter = await staff(browser, 'waiter', 'floor');
  await heading(kitchen, 'Kitchen display').waitFor();
  await kitchen.bringToFront();
  await kitchen.evaluate(() => {
    window.ticketArrivals = {};
    const record = () => {
      for (const label of document.querySelectorAll('.ticket-heading > div > span')) {
        window.ticketArrivals[label.textContent] ??= Date.now();
      }
    };
    new MutationObserver(record).observe(document.body, { childList: true, subtree: true, characterData: true });
    record();
  });
  const latencies = [];
  const starts = Date.now();
  for (let index = 0; index < 60; index++) {
    await delay(Math.max(0, starts + 10000 * (index + 1) - Date.now()));
    const started = Date.now();
    const order = await post(waiter.context(), '/orders', {
      channel: 'takeaway', items: [{menuId: 'dal', quantity: 1}],
    });
    const label = 'Curry · KOT-' + order.kot;
    const ticket = text(kitchen, label);
    await ticket.waitFor({timeout: 8000});
    const arrival = await kitchen.evaluate((label) => window.ticketArrivals[label], label);
    assert.ok(arrival >= started, 'Ticket render timestamp should follow order submission.');
    latencies.push(arrival - started);
    assert.equal(await ticket.count(), 1);
    if ((index + 1) % 10 === 0) {
      console.log('T-24 progress: ' + (index + 1) + ' of 60 tickets visible.');
    }
  }
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1];
  console.log('T-24: 60 tickets in 10 minutes, p95 ' + p95 + ' ms, maximum ' + latencies.at(-1) + ' ms.');
  assert.ok(p95 <= 1000, '95% of tickets must be visible within one second.');
}

async function staffWorkflows(browser) {
  const owner = await staff(browser, 'owner', 'floor');
  owner.setDefaultTimeout(9000);
  for (const [route, title] of [['floor','Floor plan'], ['orders','Orders'], ['kitchen','Kitchen display'], ['billing','Billing'],
    ['menu','Menu manager'], ['inventory','Inventory'], ['settlements','Settlements'], ['reports','Day report'], ['settings','Settings']]) {
    await owner.goto(base + '/#' + route);
    await heading(owner, title).waitFor();
    for (const width of [390, 768, 1440]) await checkLayout(owner, width);
  }
  await owner.goto(base + '/#floor');
  await button(owner, /^Table 07 Reserved/).click();
  await button(owner, 'Seat guests').click();
  await heading(owner, 'Table 07 order').waitFor();
  for (const [dish, count, option] of [['Paneer Tikka',1,/Extra paneer/], ['Punjabi Chicken Curry',1,/Less spicy/],
    ['Dal Makhani',1], ['Butter Naan',6], ['Masala Soda',4]]) {
    await button(owner, new RegExp(dish + ' ₹')).click();
    if (option) await owner.getByLabel(option).check();
    await label(owner, 'Quantity').fill(String(count));
    await button(owner, 'Add to order').click();
  }
  await label(owner, 'Allergy note for kitchen').fill('Allergy: nuts');
  await button(owner, 'Send to kitchen').click();
  await heading(owner, 'Sent to kitchen').waitFor();
  await owner.goto(base + '/#kitchen');
  const table = owner.getByRole('article').filter({has: heading(owner, 'Table 07')});
  for (const station of ['Tandoor', 'Curry', 'Drinks']) {
    const ticket = table.filter({hasText: station + ' · KOT-'});
    for (const action of ['Read and understood', 'Start', 'Mark ready']) await button(ticket, action).click();
    await ticket.waitFor({ state: 'detached' });
  }
  await text(table, 'Pass').waitFor();
  await owner.goto(base + '/#floor');
  await button(owner, /^Table 07 Ready/).click();
  await button(owner, 'Mark served').click();
  await button(owner, 'Mark served').waitFor({ state: 'detached' });
  await button(owner, /^Table 07 Occupied/).click();
  await button(owner, 'Open bill').click();
  await label(owner, 'Discount (₹)').fill('100');
  await label(owner, 'Discount reason').fill('Loyalty benefit');
  await text(owner, '₹1,743.00').first().waitFor();
  await button(owner, 'UPI').click();
  assert.equal(await button(owner, 'Simulate confirmation').count(), 0);
  await button(owner, 'Record UPI payment').click();
  await text(owner, 'pending').waitFor();
  assert.ok(await button(owner, 'Finalize bill').isDisabled());
  await button(owner, 'Simulate confirmation').click();
  await button(owner, 'Finalize bill').click();
  await heading(owner, 'Paid receipt').waitFor();
  await text(owner, '₹1,743.00').first().waitFor();
  await owner.goto(base + '/#billing');
  await button(owner.locator('.data-row').filter({hasText: 'Table 04'}), 'Open bill').click();
  await button(owner, 'By dish').click();
  const items = owner.locator('.split-items').getByRole('checkbox');
  await items.first().check();
  await button(owner, 'Record CASH payment').click();
  await text(owner, 'confirmed').waitFor();
  assert.ok(await items.first().isDisabled());
  await items.last().check();
  await button(owner, 'Record CASH payment').click();
  await button(owner, 'Finalize bill').click();
  await heading(owner, 'Paid receipt').waitFor();
  await owner.goto(base + '/#settlements');
  await button(owner, 'Load sample').click();
  await text(owner, 'Refund RF-209 listed twice').waitFor();
  await owner.goto(base + '/shop');
  await heading(owner, 'Masala Junction').waitFor();
  for (const width of [390, 768, 1440]) await checkLayout(owner, width);
  await label(owner, 'Describe what you want to order').fill('two chicken biryani and a raita');
  await button(owner, 'Suggest dishes').click();
  await button(owner, 'Add suggested dishes').click();
  await button(owner, /Review and pay.*761/).waitFor();
  console.log('Staff screens, storefront, Table 7 payment, dish splits and settlement passed at the browser.');
}

async function commercialWorkflows(browser) {
  const owner = await staff(browser, 'owner', 'outlets');
  owner.setDefaultTimeout(12000);
  await heading(owner, 'Restaurant outlets').waitFor();
  await label(owner, 'Outlet ID').fill('indiranagar');
  await label(owner, 'Restaurant name').fill('Curry Leaf Kitchen');
  await label(owner, 'Area').fill('Indiranagar');
  await label(owner, 'City').fill('Bengaluru');
  await label(owner, 'PIN code').fill('560038');
  await label(owner, 'Restaurant phone').fill('8000000001');
  await label(owner, 'Food licence').fill('11226001001235');
  await label(owner, 'Licence expiry').fill('2099-12-31');
  await button(owner, 'Create outlet').click();
  await text(owner, 'Curry Leaf Kitchen').waitFor();
  await button(owner.locator('.data-row').filter({hasText: 'Curry Leaf Kitchen'}), 'Switch').click();
  await text(owner.locator('.outlet'), 'Curry Leaf Kitchen').waitFor();
  for (const [route, title] of [['purchases', 'Purchases'], ['reservations', 'Reservations'],
    ['campaigns', 'Guest campaigns'], ['fees', 'Flat-fee invoices'], ['deliveries', 'Deliveries']]) {
    await owner.goto(base + '/#' + route);
    await heading(owner, title).waitFor();
    for (const width of [390, 768, 1440]) await checkLayout(owner, width);
  }
  await owner.goto(base + '/#purchases');
  await label(owner, 'Supplier name').fill('Fresh Produce');
  await label(owner, 'Supplier email').fill('purchases@example.test');
  const supplierSaved = owner.waitForResponse((response) => response.url().endsWith('/api/v1/suppliers') && response.request().method() === 'POST');
  await button(owner, 'Add supplier').click();
  const supplier = await supplierSaved;
  assert.equal(supplier.status(), 200, await supplier.text());
  await owner.locator('select[name="ingredient"]').selectOption('chicken');
  await label(owner, 'Use per day').fill('9000');
  await label(owner, 'Reserve quantity').fill('5000');
  await label(owner, 'Order in multiples of').fill('1000');
  await button(owner, 'Save purchase plan').click();
  await button(owner, 'Request purchase').click();
  await button(owner, 'Review purchase').click();
  await label(owner, 'Quantity received').fill('10000');
  await button(owner, 'Record delivery').click();
  await owner.getByText(/10000 of 41000 received/).waitFor();
  await owner.goto(base + '/#fees');
  await owner.evaluate(() => { window.print = () => { document.body.dataset.printInvoked = 'true'; }; });
  await button(owner, 'Print statement').click();
  await owner.locator('body[data-print-invoked="true"]').waitFor();
  const diner = await browser.newPage();
  diner.setDefaultTimeout(12000);
  await diner.goto(base + '/network');
  await label(diner, 'Delivery PIN code').fill('560038');
  await button(diner, 'Search').click();
  await text(diner, 'Curry Leaf Kitchen').waitFor();
  await diner.locator('.data-row').filter({hasText: 'Curry Leaf Kitchen'}).getByRole('link', {name: 'View menu', exact: true}).click();
  await heading(diner, 'Curry Leaf Kitchen').waitFor();
  await diner.getByRole('link', {name: 'Reservations', exact: true}).click();
  await button(diner, 'Find a table').waitFor();
  const future = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Kolkata'}).format(Date.now() + 86400000);
  await label(diner, 'Date').fill(future);
  await button(diner, 'Find a table').click();
  await diner.getByRole('link', {name: 'Verify phone to reserve', exact: true}).click();
  await label(diner, 'India mobile number').fill('9876500088');
  await button(diner, 'Get verification code').click();
  const code = diner.getByText(/Local demo code \d{6}/);
  await code.waitFor();
  await label(diner, 'Verification code').fill((await code.innerText()).match(/\d{6}/)[0]);
  await label(diner, 'First name for a new profile').fill('Dev');
  await label(diner, 'Earn and redeem points').check();
  await button(diner, 'Verify phone').click();
  await heading(diner, 'Dev · 0 points').waitFor();
  await diner.getByRole('link', {name: 'Continue reservation', exact: true}).click();
  await label(diner, 'Date').fill(future);
  await button(diner, 'Find a table').click();
  await label(diner, 'Guest name').fill('Dev');
  await button(diner, 'Reserve').first().click();
  await diner.getByText(/Reservation confirmed for Dev/).waitFor();
  await label(diner, 'Language').selectOption('hi');
  await heading(diner, 'आरक्षण').waitFor();
  await label(diner, 'Language').selectOption('kn');
  await heading(diner, 'ಮೀಸಲಾತಿಗಳು').waitFor();
  await owner.context().close();
  await diner.close();
  console.log('P1 browser checks passed: outlet setup, purchases, invoice printing, network search, verified reservation, guest consent and language switching.');
}

async function advancedWorkflows(browser) {
  const owner = await staff(browser, 'owner', 'floor');
  owner.setDefaultTimeout(15000);
  await button(owner, /^Table 07 Reserved/).click();
  await button(owner, 'Seat guests').click();
  await heading(owner, 'Table 07 order').waitFor();
  await owner.goto(base + '/#floor');
  await button(owner, /^Table 07 Occupied/).click();
  await button(owner, 'Table QR ordering').click();
  await button(owner, 'Generate QR link').click();
  await owner.getByRole('img', {name: 'Scan to order at table 7'}).waitFor();
  const url = await owner.getByRole('link', {name: 'Open table link'}).getAttribute('href');
  assert.match(url, /^\/table\/koramangala\//);

  const diner = await browser.newPage();
  diner.setDefaultTimeout(15000);
  await diner.goto(base + url);
  await heading(diner, 'Masala Junction · Table 7').waitFor();
  await button(diner, /Dal Makhani ₹/).click();
  await button(diner, 'Add to order').click();
  await label(diner, 'Allergy note for kitchen').fill('Allergy: nuts');
  await button(diner, 'Review table order').click();
  await text(diner, '₹304.50').waitFor();
  await button(diner, 'Send to kitchen').click();
  await diner.getByText(/Sent as KOT-1184/).waitFor();
  await owner.goto(base + '/#kitchen');
  await text(owner, 'Curry · KOT-1184').waitFor();
  await text(owner, 'Allergy: nuts').waitFor();

  for (const [route, title] of [['forecast', 'Demand forecast'], ['menu-engineering', 'Menu engineering'],
    ['shared-delivery', 'Shared delivery']]) {
    await owner.goto(base + '/#' + route);
    await heading(owner, title).waitFor();
    for (const width of [390, 768, 1440]) await checkLayout(owner, width);
  }
  await label(owner, 'Enable shared delivery').check();
  await label(owner, 'Pickup latitude').fill('12.93');
  await label(owner, 'Pickup longitude').fill('77.62');
  await label(owner, 'Eligible delivery PIN codes').fill('560034');
  const configured = owner.waitForResponse((response) => response.url().endsWith('/api/v1/delivery-pools/settings'));
  await button(owner, 'Save routing settings').click();
  const settings = await configured;
  assert.equal(settings.status(), 200, await settings.text());

  const phone = '9876520009';
  const {demoCode} = await post(diner.context(), '/public/guest/challenge', {phone});
  const verified = await post(diner.context(), '/public/guest/verify', {phone, code: demoCode, name: 'Suma'});
  await diner.evaluate((token) => sessionStorage.setItem('dinely-guest', token), verified.token);
  await diner.goto(base + '/guest');
  await label(diner, 'Assistant name').fill('Browser test assistant');
  const expiry = new Date(Date.now() + 3600000);
  const localExpiry = new Date(expiry.getTime() - expiry.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  await label(diner, 'Access expires').fill(localExpiry);
  await button(diner, 'Create assistant access').click();
  const token = await label(diner, 'Assistant token shown once').inputValue();
  const headers = { Authorization: 'Bearer ' + token };
  const cart = await diner.request.post(base + '/api/v1/agent/outlets/koramangala/cart', {headers, data: {
    items: [{menuId: 'biryani', quantity: 2}, {menuId: 'raita', quantity: 1}], distance: 3.2,
  }});
  assert.equal(cart.status(), 200, await cart.text());
  const id = (await cart.json()).id;
  const approval = await diner.request.post(base + '/api/v1/agent/outlets/koramangala/cart/' + id + '/approval', {headers, data: {}});
  assert.equal(approval.status(), 200, await approval.text());
  await diner.goto(base + (await approval.json()).path);
  await heading(diner, 'Review assistant cart').waitFor();
  await label(diner, 'Name').fill('Suma');
  await label(diner, 'Contact phone').fill(phone);
  await label(diner, 'Delivery address').fill('45 Demo Street');
  await button(diner, 'Approve and pay ₹761.00').click();
  await diner.getByRole('heading', {name: /^Order DD-/}).waitFor();
  await diner.getByText('₹761.00', {exact: true}).waitFor();
  console.log('P2 browser checks passed: seated table QR order, kitchen handoff, planning screens, delivery settings and diner-approved assistant checkout.');
}

const check = await fetch(base + '/api/health').catch(() => null);
assert.equal(check, null, 'Test port is already occupied. Choose a free DINELY_TEST_PORT.');
const root = fileURLToPath(new URL('../', import.meta.url));
const server = spawn('python', ['-m', 'uvicorn', 'dinely.app:app', '--app-dir', root, '--host', '127.0.0.1', '--port', port, '--log-level', 'warning'], {
  cwd: root,
  env: {...process.env, DINELY_DB: join(directory, 'demo.sqlite'), DINELY_DEMO: '1'}, stdio: 'inherit', windowsHide: true,
});
let browser;
try {
  for (let count = 0; count < 80; count++) {
    if ((await fetch(base + '/api/health').catch(() => null))?.ok) break;
    if (count === 79 || server.exitCode != null) throw Error('Test server did not start.');
    await delay(250);
  }
  const localChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const executablePath = process.env.CHROME_PATH || (existsSync(localChrome) ? localChrome : undefined);
  browser = await chromium.launch({executablePath, headless: true});
  const results = await Promise.allSettled(loadRun
    ? [saturdayLoad(browser)]
    : advancedRun ? [advancedWorkflows(browser)]
    : commercialRun ? [commercialWorkflows(browser)]
    : [offlineKitchen(browser), unpaidDirectTimeout(browser), staffWorkflows(browser)]);
  for (const result of results) if (result.status === 'rejected') errors.push(result.reason.stack);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }
  await rm(directory, {recursive: true, force: true});
}

