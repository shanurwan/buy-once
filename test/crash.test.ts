import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { after, before, test } from 'node:test';
import type { Outcome, Purchase } from '../src/buy.ts';
import type { Profile, Recipe } from '../src/recipe.ts';
import { startStore, type Fault } from '../src/store.ts';
import { startModels } from './scripted-models.ts';

// Kill the buyer at every moment around every write, start two new ones at once, and count the orders at the store.
const recipe = JSON.parse(readFileSync('recipes/northfold.json', 'utf8')) as Recipe;
const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const approval = { item: 'Hand grinder', quantity: 1, recurring: false, maxTotalCents: 5400, shipTo: 'Sam Reed, 12 Hill St, Austin, TX 78701' };
let models: Awaited<ReturnType<typeof startModels>>;
before(async () => { models = await startModels(); });
after(() => models.close());

async function work(purchase: Purchase, dieAt?: number): Promise<Outcome | 'died'> {
  const env = { ...process.env, ANTHROPIC_BASE_URL: models.url, ANTHROPIC_API_KEY: 'scripted', DIE_AT: String(dieAt), DIE_IN: purchase.journalDir };
  const child = spawn(process.execPath, [...(dieAt ? ['--import', './test/die-at.ts'] : []), 'src/worker.ts', 'buy-once', JSON.stringify(purchase)], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  child.stdout.on('data', (d) => { said += d; });
  const [code, signal] = (await once(child, 'close')) as [number | null, string | null];
  if (signal === 'SIGKILL') return 'died';
  assert.equal(code, 0);
  return JSON.parse(said) as Outcome;
}

type Ending = { moment: number; before: number; after: number; said: string[] };
/** One crash. Null if the worker finished before it got to this moment. */
async function crash(fault: Fault, moment: number): Promise<Ending | null> {
  const store = await startStore(fault);
  const purchase: Purchase = { id: 'p', storeUrl: store.url, approval, profile, recipe, model: 'claude-sonnet-5-6', journalDir: mkdtempSync(`${tmpdir()}/crash-`) };
  try {
    if ((await work(purchase, moment)) !== 'died') return null;
    const before = store.orders.length;
    const again = await Promise.all([work(purchase), work(purchase)]);
    again.push(await work(purchase));
    return { moment, before, after: store.orders.length, said: again.map((o) => (o as Outcome).status) };
  } finally { await store.close(); }
}

for (const fault of ['none', 'lost-reply'] as const) {
  test(`killed at every write, then restarted twice at once (${fault}): never two orders, never stuck`, { timeout: 300_000 }, async (t) => {
    const endings: Ending[] = [];
    let next = 1;
    let finished = false;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (!finished) { const e = await crash(fault, next++); if (e) endings.push(e); else finished = true; }
    }));
    endings.sort((a, b) => a.moment - b.moment);
    for (const e of endings) t.diagnostic(`moment ${e.moment}: ${e.before} orders at the crash, ${e.after} at the end, workers said ${e.said.join(', ')}`);
    assert.ok(endings.length >= 6, 'the worker has to be killed for this to mean anything');
    for (const e of endings) {
      assert.ok(e.after <= 1, `moment ${e.moment}: ${e.after} orders`);
      // Nobody may be told that nothing was bought when something was, and a purchase that never left has to go through.
      if (e.after === 1) assert.ok(!e.said.slice(-1).includes('not_bought'), `moment ${e.moment}: there is an order, and the last worker says there is none`);
      else assert.deepEqual(e.said.slice(-1), ['unknown'], `moment ${e.moment}: no order, and nobody was told that a payment may have left`);
    }
  });
}
