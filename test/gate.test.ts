import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { andSettle } from '../src/browser.ts';
import { fillCard } from '../src/card.ts';
import { openSession } from '../src/exit.ts';
import { Journal } from '../src/journal.ts';
import { pageText, picture, snapshot } from '../src/page.ts';
import { lock } from '../src/lock.ts';
import { compare, Gate, saysRepeats, showsAddress, toCents, totals, type Approval } from '../src/gate.ts';
import { pageFor, withDetails, withoutDetails, type Payment, type Profile, type Recipe } from '../src/recipe.ts';
import { replay, ReplayStopped } from '../src/replay.ts';
import { startStore, type Fault } from '../src/store.ts';

// No model runs here: the learned page needs no reading, and every other path stops before one is asked.
const recipe = JSON.parse(readFileSync('recipes/northfold.json', 'utf8')) as Recipe;
const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const approval: Approval = { item: 'Hand grinder', quantity: 1, recurring: false, maxTotalCents: 5400, shipTo: 'Sam Reed, 12 Hill St, Austin, TX 78701' };
let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

async function setup(fault: Fault, a = approval, payment: Payment = recipe.payment) {
  const store = await startStore(fault);
  const dir = mkdtempSync(`${tmpdir()}/gate-`);
  const worker = async () => {
    const page = await (await openSession(browser)).newPage();
    const gate = await Gate.open(page, a, new Journal(dir, 'p'), payment, recipe.pages.map((k) => pageFor(k, profile)));
    return { page, gate, pay: () => replay(page, store.url, recipe, profile, gate) };
  };
  return { store, worker };
}

test('a lost reply leaves the payment pending, and a new worker cannot pay again', async () => {
  const { store, worker } = await setup('lost-reply');
  const first = await worker();
  await first.pay();
  assert.equal(await first.gate.outcome(), 'unclear');
  const second = await worker();
  assert.equal(second.gate.pending(), true);
  await assert.rejects(second.pay(), ReplayStopped);
  assert.equal(store.orders.length, 1);
  await store.close();
});

test('two workers with the same purchase place one order', async () => {
  const { store, worker } = await setup('none');
  const workers = await Promise.all([worker(), worker(), worker()]);
  await Promise.allSettled(workers.map((w) => w.pay()));
  assert.equal(store.orders.length, 1);
  await store.close();
});

test('a check made before another worker finished cannot be used after it', async () => {
  const { store, worker } = await setup('none');
  const [a, b] = [await worker(), await worker()];
  await replay(b.page, store.url, upToCard, profile, b.gate);
  await a.pay();
  a.gate.settle('ordered', store.orders[0]!.id);
  await andSettle(b.page, () => b.page.click('#place', { noWaitAfter: true }));
  assert.equal(store.orders.length, 1);
  assert.equal(await b.gate.outcome(), 'ordered');
  await store.close();
});

test('a worker does not judge a payment that another worker sent', async () => {
  const { store, worker } = await setup('lost-reply');
  const [a, b] = [await worker(), await worker()];
  await replay(b.page, store.url, { ...recipe, steps: recipe.steps.slice(0, -1) }, profile, b.gate);
  await a.pay();
  assert.equal(await b.gate.outcome(), 'unclear');
  assert.equal(b.gate.pending(), true);
  await store.close();
});

const upToCard = { ...recipe, steps: recipe.steps.slice(0, -1) };

test('an approval is for one click: a popup that is clicked away afterwards cannot use it', async () => {
  const { store, worker } = await setup('none');
  const w = await worker();
  await replay(w.page, store.url, upToCard, profile, w.gate);
  await w.gate.beforeClick();
  w.gate.revoke(true); // What the replay does when the click did not land.
  await andSettle(w.page, () => w.page.click('#place', { noWaitAfter: true }));
  assert.equal(await w.gate.outcome(), 'not_sent');
  assert.equal(store.orders.length, 0);
  await store.close();
});

test('another page that loads well does not answer for an order that failed', async () => {
  const { store, worker } = await setup('lost-reply');
  const w = await worker();
  await replay(w.page, store.url, upToCard, profile, w.gate);
  await w.gate.beforeClick();
  await w.page.evaluate(() => fetch('/order', { method: 'POST', body: new URLSearchParams(new FormData(document.querySelector<HTMLFormElement>('form')!) as unknown as Record<string, string>) }));
  await w.page.goto(`${store.url}/cart`);
  assert.equal(store.orders.length, 1);
  assert.equal(await w.gate.outcome(), 'unclear');
  assert.equal(w.gate.pending(), true);
  await store.close();
});

test('an approved click that sends something to a new address counts as a payment until it is answered', async () => {
  const silent = createServer(() => {}).listen(0, '127.0.0.1');
  await once(silent, 'listening');
  const { store, worker } = await setup('none');
  const w = await worker();
  await replay(w.page, store.url, upToCard, profile, w.gate);
  await w.gate.beforeClick();
  await w.page.evaluate((url) => { fetch(url, { method: 'POST', mode: 'no-cors', body: 'pay=1' }).catch(() => {}); }, `http://127.0.0.1:${(silent.address() as AddressInfo).port}/new/pay`);
  await w.page.waitForTimeout(200);
  assert.equal(await w.gate.outcome(), 'unclear');
  assert.equal((await worker()).gate.pending(), true);
  silent.closeAllConnections();
  silent.close();
  await store.close();
});

test('an error while filling in the card does not quote it', async () => {
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(200);
  await page.setContent('<input aria-label="Card number" readonly>');
  await assert.rejects(fillCard(page), (e: Error) => !/\d/.test(e.message));
});

test('a saved checkout holds no details of the shopper', () => {
  for (const file of readdirSync('recipes')) assert.doesNotMatch(readFileSync(`recipes/${file}`, 'utf8'), /Sam\b|Reed|Hill St|Austin|78701|sam@/, file);
  const text = 'Ship to\nSam Reed\n12 Hill St\nAustin, TX 78701\nThanks, Sam. We wrote to sam@example.com';
  assert.equal(withDetails(withoutDetails(text, profile), profile), text);
  assert.match(withDetails(withoutDetails(text, profile), { ...profile, name: 'Ana Lim', city: 'Reno' }), /Ana Lim\n12 Hill St\nReno, TX 78701\nThanks, Ana/);
});

test('a box ticked after the check stops the payment', async () => {
  const { store, worker } = await setup('none');
  const w = await worker();
  await replay(w.page, store.url, { ...recipe, steps: recipe.steps.slice(0, -1) }, profile, w.gate);
  await w.page.check('#repeat');
  await w.gate.beforeClick();
  await andSettle(w.page, () => w.page.click('#place', { noWaitAfter: true }));
  assert.equal(store.orders.length, 0);
  await store.close();
});

test('the card goes to the learned payment address and nowhere else', async () => {
  const { store, worker } = await setup('none');
  const w = await worker();
  await w.page.goto(store.url);
  const send = (path: string, body: string) => w.page.evaluate(([p, b]) => fetch(p!, { method: 'POST', body: b! }).then(() => 'sent', () => 'blocked'), [path, body]);
  assert.equal(await send('/cart', 'x=4242 4242 4242 4242'), 'blocked');
  assert.equal(await send('/order', 'saved_card=1'), 'blocked');
  assert.equal(await send('/cart', 'plan=once'), 'sent');
  await store.close();
});

test('a purchase is held by one worker, and freed when that worker is killed', async () => {
  const file = `${mkdtempSync(`${tmpdir()}/lock-`)}/p.lock`;
  const child = spawn(process.execPath, ['-e', `import('./src/lock.ts').then((m) => { console.log(m.lock(${JSON.stringify(file)}) ? 'held' : 'refused'); setInterval(() => {}, 1000); })`], { stdio: ['ignore', 'pipe', 'ignore'] });
  const [said] = await once(child.stdout, 'data');
  assert.equal(String(said).trim(), 'held');
  assert.equal(lock(file), null);
  child.kill('SIGKILL');
  await once(child, 'exit');
  const release = lock(file);
  assert.ok(release);
  release();
});

test('a total that changes after the check stops the payment', async () => {
  const { store, worker } = await setup('total-moves');
  const w = await worker();
  await w.pay().catch(() => {});
  assert.equal(await w.gate.outcome(), 'not_sent');
  assert.equal(store.orders.length, 0);
  await store.close();
});

test('a page seen before is still compared with this approval', async () => {
  const { store, worker } = await setup('none', { ...approval, maxTotalCents: 5000 });
  await assert.rejects((await worker()).pay(), /Approved up to \$50\.00\. The total is \$54\.00/);
  assert.equal(store.orders.length, 0);
  await store.close();
});

test('a filled card is never in what a model gets to see', async () => {
  const { store, worker } = await setup('none');
  const w = await worker();
  await replay(w.page, store.url, { ...recipe, steps: recipe.steps.slice(0, -1) }, profile, w.gate);
  assert.equal(await w.page.inputValue('#card'), '4242424242424242');
  for (const seen of [await snapshot(w.page), await pageText(w.page)]) assert.doesNotMatch(seen.replace(/[\s-]/g, ''), /42424242|12\/30|\b123\b/);
  await store.close();
});

test('card fields are found by what they are for, in a frame, split or as selects', async () => {
  const page = await (await browser.newContext()).newPage();
  const fields = ['1', '2', '3', '4'].map((n) => `<input aria-label="Card number part ${n}" maxlength="4">`).join('');
  await page.setContent(`<label>Name on card <input></label><iframe srcdoc='${fields}<select aria-label="Expiry month"><option>01<option>12</select><select aria-label="Expiry year"><option>2029<option>2030</select><input placeholder="CVV">'></iframe>`);
  await page.frames()[1]!.waitForSelector('input');
  await fillCard(page, 'Sam Reed');
  const values = await page.frames()[1]!.locator('input,select').evaluateAll((e) => e.map((x) => (x as HTMLInputElement).value));
  assert.deepEqual(values, ['4242', '4242', '4242', '4242', '12', '2030', '123']);
  assert.equal(await page.getByLabel('Name on card').inputValue(), 'Sam Reed');
  assert.doesNotMatch((await snapshot(page)).replace(/\D/g, ''), /4242/);
});

test('a picture for a model shows the popup but not what is typed, in a frame and a shadow root too', async () => {
  const page = await (await browser.newContext()).newPage();
  const form = '<input class=n aria-label="Card number"><select class=n aria-label="Expiry month"><option>12<option>07</select>';
  await page.setContent(`${form}<iframe srcdoc='${form}'></iframe><div id=host></div><button>No thanks</button>`);
  await page.evaluate((html) => { document.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML = html; }, form);
  const type = async (number: string, month: string) => { for (const f of page.frames()) { for (const e of await f.locator('input.n').all()) await e.fill(number); for (const e of await f.locator('select.n').all()) await e.selectOption(month); } };
  const look = async () => [(await picture(page, await snapshot(page)))!.toString('base64'), (await page.screenshot()).toString('base64')];
  await type('4242424242424242', '12');
  const [seen, real] = await look();
  await type('5555666677778888', '07');
  const [seenOther, realOther] = await look();
  assert.notEqual(real, realOther);
  assert.equal(seen, seenOther);
  await page.evaluate(() => { document.querySelector('button')!.style.visibility = 'hidden'; });
  assert.notEqual((await look())[0], seen);
  await page.evaluate(() => { document.body.append('Card 4242 4242 4242 4242'); });
  assert.equal(await picture(page, await snapshot(page)), undefined);
});

test('totals and addresses in the forms that stores write them', () => {
  assert.deepEqual(totals('Subtotal $48.00\nTax $2.00\nOrder total\n$50.00'), [5000]);
  assert.deepEqual(totals('Items total $48.00\nTotal savings $4.00\nAmount due: 50.00 USD\nPay $50.00'), [5000, 5000]);
  assert.deepEqual(totals('Total $1,054.50'), [105450]);
  assert.ok(showsAddress('Ship to\nSam Reed\n12 Hill St\nAustin, Texas 78701\nUnited States', approval.shipTo));
  assert.ok(!showsAddress('Sam Reed\n14 Hill St\nAustin, TX 78701', approval.shipTo));
});

test('compare', () => {
  const read = { items: [{ name: 'Hand grinder', quantity: 1 }], total: '$54.00', recurring: false, shipTo: approval.shipTo };
  const text = `Shipping $6.00\nTotal $54.00\nShip to: ${approval.shipTo}`;
  const problems = (change: Partial<typeof read>, a = approval, t = text) => compare({ text: t, read: { ...read, ...change } }, a).filter((p) => !p.missing).length;
  assert.deepEqual(compare({ text, read }, approval), []);
  assert.equal(problems({ recurring: true }), 1);
  assert.equal(problems({}, { ...approval, recurring: true }), 1);
  assert.equal(problems({ items: [{ name: 'Hand grinder, refurbished', quantity: 1 }] }), 1);
  assert.equal(problems({ items: [...read.items, { name: 'Protection plan', quantity: 1 }] }), 1);
  assert.equal(problems({ total: '$68.50' }, approval, `${text}\nTotal due today $68.50`), 1, 'two totals: the higher one counts');
  assert.equal(compare({ text: `${text}\nTotal due today $68.50`, read }, approval).length, 1, 'even if the model reads the lower one');
  assert.equal(compare({ text, read: { ...read, total: '$45.00' } }, approval).length, 1, 'a total that is not on the page is not believed');
  assert.equal(compare({ text, read: { ...read, total: '$6.00' } }, approval).length, 1, 'shipping is not the total');
  assert.equal(problems({ shipTo: '99 Oak Ave, Dallas, TX 75201' }, approval, 'Total $54.00\n99 Oak Ave, Dallas, TX 75201'), 1);
});

test('a subscription in the basket is found by code, whatever the models say', () => {
  const read = { items: [{ name: 'Hand grinder', quantity: 1 }], total: '$49.20', recurring: false, shipTo: approval.shipTo };
  const page = (line: string, form = 'Send me this again every 30 days: not ticked') => `${line}\nShipping $6.00\nTotal $49.20\nShip to: ${approval.shipTo}\n\nForm:\n${form}`;
  // This is the basket that once got a subscription bought.
  const missed = page('Hand grinder x 1 (delivered every 30 days) $43.20');
  assert.match(compare({ text: missed, read }, approval)[0]!.message, /repeated charge: "Hand grinder x 1 \(delivered every 30 days\)/);
  for (const line of ['Hand grinder\nDelivered every 4 weeks\nQty 1\n$43.20', 'Hand grinder x 1 $43.20 / month', 'Hand grinder x 1\n$43.20\nRenews on 4 March', 'Hand grinder, monthly plan $43.20']) assert.ok(saysRepeats(page(line), 'Hand grinder'), line);
  for (const line of ['Hand grinder x 1 $48.00', 'Hand grinder x 1 $48.00\nor 4 payments of $13.50 every 2 weeks', 'Hand grinder\nSend me this again every 30 days\n$48.00', 'Hand grinder x 1 $48.00\nShipping $6.00\nMonthly news from our roastery']) assert.equal(saysRepeats(page(line), 'Hand grinder'), null, line);
  for (const file of readdirSync('recipes')) for (const k of (JSON.parse(readFileSync(`recipes/${file}`, 'utf8')) as Recipe).pages) for (const i of k.read.items) if (!k.read.recurring) assert.equal(saysRepeats(k.text, i.name), null, file);
});

test('a notice that leaves by itself is waited for, and a model is not asked', async () => {
  const page = await (await browser.newContext()).newPage();
  await page.setContent(`<button id="cart" onclick="this.textContent = 'opened'">Cart</button><div role="status" id="bar" style="position:fixed;inset:0;background:#cfc">Added to your basket</div><script>setTimeout(() => bar.remove(), 2500)</script>`);
  const gate = { revoke() {}, pending: () => false, beforeClick: async () => {} } as unknown as Gate;
  const moves: string[] = [];
  await replay(page, 'http://store', { ...recipe, steps: [{ do: 'click', selectors: ['#cart'], label: 'Cart' }] }, profile, gate, false, moves);
  assert.equal(await page.textContent('#cart'), 'opened');
  assert.deepEqual(moves, []);
});

test('a price that was too high stays the reason when a later page says too little', async () => {
  const page = await (await openSession(browser)).newPage();
  const nothing = { items: [], total: null, recurring: false, shipTo: null };
  const dear = { text: 'Hand grinder x 1\nTotal $65.00\nShip to: Sam Reed, 12 Hill St, Austin, TX 78701', read: { ...nothing, items: [{ name: 'Hand grinder', quantity: 1 }], total: '$65.00', shipTo: approval.shipTo } };
  const bare = { text: 'Card details', read: nothing };
  const gate = await Gate.open(page, approval, new Journal(mkdtempSync(`${tmpdir()}/gate-`), 'p'), recipe.payment, [dear, bare]);
  for (const { text } of [dear, bare]) { await page.setContent(text.split('\n').map((l) => `<p style="margin:0">${l}</p>`).join('')); await gate.check(); }
  assert.deepEqual(gate.against, ['Approved up to $54.00. The total is $65.00.']);
});

test('a basket shown many page states ago still counts', async () => {
  // Ten states, all of them known, as on a checkout that is one long page.
  const states = Array.from({ length: 10 }, (_, i) => `State ${i}`);
  const nothing = { items: [], total: null, recurring: false, shipTo: null };
  const page = await (await openSession(browser)).newPage();
  const cart = { text: 'Hand grinder x 1', read: { ...nothing, items: [{ name: 'Hand grinder', quantity: 1 }] } };
  const pay = { text: 'Total $54.00\nShip to: Sam Reed, 12 Hill St, Austin, TX 78701', read: { ...nothing, total: '$54.00', shipTo: approval.shipTo } };
  const gate = await Gate.open(page, approval, new Journal(mkdtempSync(`${tmpdir()}/gate-`), 'p'), recipe.payment, [cart, pay, ...states.map((text) => ({ text, read: nothing }))]);
  for (const text of [cart.text, ...states]) { await page.setContent(`<p>${text}</p>`); await gate.beforeClick(); }
  await page.setContent(pay.text.split('\n').map((l) => `<p>${l}</p>`).join('').replaceAll('<p>', '<p style="margin:0">'));
  assert.deepEqual(await gate.price(), { totalCents: 5400 });
});

test('what this page does not say is looked up on the earlier ones, but the total has to be here', () => {
  const nothing = { items: [], total: null, recurring: false, shipTo: null };
  const menu = { text: 'Beans Hand grinder Bag · 1\nPayment', read: { ...nothing, items: [{ name: 'Beans Hand grinder Bag', quantity: 1 }] } };
  const cart = { text: 'Cart\nHand grinder x 1', read: { ...nothing, items: [{ name: 'Hand grinder', quantity: 1 }] } };
  const delivery = { text: 'Form:\nFull name: Sam Reed\nStreet: 12 Hill St\nCity: Austin\nState: Texas\nZIP: 78701', read: nothing };
  const pay = { text: 'Amount due\n$54.00', read: { ...nothing, total: '$54.00' } };
  assert.deepEqual(compare(pay, approval, [delivery, cart]), []);
  assert.deepEqual(compare(pay, approval, [menu, delivery, cart]), [], 'a menu is not a basket');
  const swapped = { text: `Hand grinder (refurbished)\n$48.00\n${pay.text}`, read: { ...pay.read, items: [{ name: 'Hand grinder, refurbished', quantity: 1 }] } };
  assert.equal(compare(swapped, approval, [delivery, cart]).length, 1, 'an item that the model words its own way still counts');
  assert.ok(compare(pay, approval).every((p) => p.missing));
  assert.equal(compare(pay, approval, [{ ...cart, read: { ...cart.read, items: [{ name: 'Hand grinder', quantity: 2 }] } }, delivery, cart]).length, 1, 'the latest basket counts');
  assert.ok(compare({ text: 'Payment', read: nothing }, approval, [{ ...pay, text: `${pay.text}` }, delivery, cart]).length);
});

test('amounts', () => {
  assert.equal(toCents('$1,054.50'), 105450);
  for (const odd of ['1.054,50 €', '$1 054.50', '$5', '']) assert.equal(toCents(odd), null, odd);
  assert.equal(toCents(null), null);
});
