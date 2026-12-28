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
  const results = await Promise.allSettled([offlineKitchen(browser), unpaidDirectTimeout(browser), staffWorkflows(browser)]);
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

