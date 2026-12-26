import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { compare, Gate, toCents, type Approval } from '../src/gate.ts';
import type { Profile, Recipe } from '../src/recipe.ts';
import { replay, ReplayStopped } from '../src/replay.ts';
import { startStore, type Fault } from '../src/store.ts';

// No model runs here: the learned page needs no reading, and every other path stops before one is asked.
const recipe = JSON.parse(readFileSync('recipes/northfold.json', 'utf8')) as Recipe;
const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const approval: Approval = { item: 'Hand grinder', quantity: 1, recurring: false, maxTotalCents: 5400 };
let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

async function setup(fault: Fault, a = approval) {
  const store = await startStore(fault);
  const journal = `${mkdtempSync(`${tmpdir()}/gate-`)}/p.jsonl`;
  const worker = async () => {
    const page = await (await browser.newContext()).newPage();
    const gate = await Gate.open(page, a, journal);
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
  const page = 'Total $54.00';
  assert.deepEqual(compare(seen, approval, page), []);
  assert.equal(compare({ ...seen, recurring: true }, approval, page).length, 1);
  assert.equal(compare(seen, { ...approval, recurring: true }, page).length, 1);
  assert.equal(compare({ ...seen, items: [{ name: 'Hand grinder, refurbished', quantity: 1 }] }, approval, page).length, 1);
  assert.equal(compare({ ...seen, items: [] }, approval, page).length, 1);
  assert.equal(compare({ ...seen, total: '$45.00' }, approval, page).length, 1, 'a total that is not on the page is not believed');
  assert.equal(toCents('$1,054.50'), 105450);
  assert.equal(toCents(null), null);
});
