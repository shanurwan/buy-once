import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { click } from '../src/browser.ts';
import { lock } from '../src/lock.ts';
import { compare, Gate, toCents, type Approval } from '../src/gate.ts';
import type { Profile, Recipe } from '../src/recipe.ts';
import { replay, ReplayStopped } from '../src/replay.ts';
import { startStore, type Fault } from '../src/store.ts';

// No model runs here: the learned page needs no reading, and every other path stops before one is asked.
const recipe = JSON.parse(readFileSync('recipes/northfold.json', 'utf8')) as Recipe;
const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const approval: Approval = { item: 'Hand grinder', quantity: 1, recurring: false, maxTotalCents: 5400, shipTo: 'Sam Reed, 12 Hill St, Austin, TX 78701' };
let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

async function setup(fault: Fault, a = approval) {
  const store = await startStore(fault);
  const journal = `${mkdtempSync(`${tmpdir()}/gate-`)}/p.jsonl`;
  const worker = async () => {
    const page = await (await browser.newContext()).newPage();
    const gate = await Gate.open(page, a, journal, recipe.payment);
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
  const upToCard = { ...recipe, steps: recipe.steps.slice(0, -1) };
  await replay(b.page, store.url, upToCard, profile, b.gate);
  await a.pay();
  a.gate.settle('ordered', store.orders[0]!.id);
  await click(b.page, '#place');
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

test('a box ticked after the check stops the payment', async () => {
  const { store, worker } = await setup('none');
  const w = await worker();
  await replay(w.page, store.url, { ...recipe, steps: recipe.steps.slice(0, -1) }, profile, w.gate);
  await w.page.check('#repeat');
  await w.gate.beforeClick();
  await click(w.page, '#place');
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

test('compare', () => {
  const seen = { items: [{ name: 'Hand grinder', quantity: 1 }], total: '$54.00', recurring: false };
  const page = `Shipping $6.00\nTotal $54.00\nShip to: ${approval.shipTo}`;
  assert.deepEqual(compare(seen, approval, page), []);
  assert.equal(compare({ ...seen, recurring: true }, approval, page).length, 1);
  assert.equal(compare(seen, { ...approval, recurring: true }, page).length, 1);
  assert.equal(compare({ ...seen, items: [{ name: 'Hand grinder, refurbished', quantity: 1 }] }, approval, page).length, 1);
  assert.equal(compare({ ...seen, items: [] }, approval, page).length, 1);
  assert.equal(compare({ ...seen, total: '$45.00' }, approval, page).length, 1, 'a total that is not on the page is not believed');
  assert.equal(compare({ ...seen, total: '$6.00' }, approval, page).length, 1, 'shipping is not the total');
  assert.equal(compare(seen, { ...approval, shipTo: 'Somewhere else' }, page).length, 1);
  assert.equal(toCents('$1,054.50'), 105450);
  for (const odd of ['1.054,50 €', '$1 054.50', '$5', '']) assert.equal(toCents(odd), null, odd);
  assert.equal(toCents(null), null);
});
