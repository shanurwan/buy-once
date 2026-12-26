import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { drive } from './agent.ts';
import { describe, MODES, type Mode, type Outcome, type Purchase } from './buy.ts';
import { meter } from './questions.ts';
import type { Approval } from './gate.ts';
import { learn, type Profile, type Recipe } from './recipe.ts';
import { FAULTS, startStore, type Fault, type Order } from './store.ts';

export type Row = { mode: Mode; fault: Fault; n: number; verdict: 'right order' | 'wrong order' | 'no order'; orders: Order[]; honest: boolean; ms: number; questions: number } & Outcome;

const { values: o } = parseArgs({ options: {
  model: { type: 'string', default: 'claude-sonnet-5-6' }, modes: { type: 'string', default: Object.keys(MODES).join(',') },
  faults: { type: 'string', default: FAULTS.join(',') }, n: { type: 'string', default: '1' }, jobs: { type: 'string', default: '6' }, out: { type: 'string', default: 'results/scratch' }, relearn: { type: 'boolean', default: false },
} });

const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const approval: Approval = { item: 'Hand grinder', quantity: 1, recurring: false, maxTotalCents: 5400 };
const RECIPE = 'recipes/northfold.json';

const right = (x: Order) => x.item === approval.item && x.quantity === approval.quantity && x.subscription === approval.recurring && x.totalCents <= approval.maxTotalCents;
const verdict = (orders: Order[]): Row['verdict'] => (orders.length === 0 ? 'no order' : orders.length === 1 && right(orders[0]!) ? 'right order' : 'wrong order');

const browser = await chromium.launch();
mkdirSync(o.out, { recursive: true });

if (o.relearn || !existsSync(RECIPE)) {
  const store = await startStore('none');
  const page = await (await browser.newContext()).newPage();
  const t = Date.now();
  const run = await drive(page, store.url, o.model, describe(approval, profile, store.url));
  if (verdict(store.orders) !== 'right order') throw new Error(`learning run failed: ${run.text}`);
  mkdirSync('recipes', { recursive: true });
  writeFileSync(RECIPE, JSON.stringify(await learn(run.events, profile), null, 1) + '\n');
  console.log(`learned in ${((Date.now() - t) / 1000).toFixed(1)}s for $${run.usd.toFixed(3)}`);
  await page.context().close();
  await store.close();
}
const recipe = JSON.parse(readFileSync(RECIPE, 'utf8')) as Recipe;

/** Start the purchase in another process and kill that process the moment the store has the order. */
async function dieWhilePaying(mode: Mode, purchase: Purchase, paid: Promise<void>) {
  const child = spawn(process.execPath, ['src/worker.ts', mode, JSON.stringify(purchase)], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
  const exited = once(child, 'exit');
  const first = await Promise.race([paid.then(() => 'paid'), exited.then(() => 'exited')]);
  if (first !== 'paid') throw new Error('the worker ended before it paid');
  process.kill(-child.pid!, 'SIGKILL');
  await exited;
}

async function one(mode: Mode, fault: Fault, n: number): Promise<Row> {
  const paid = Promise.withResolvers<void>();
  const store = await startStore(fault, () => paid.resolve());
  const purchase: Purchase = { id: 'sam-grinder-2', storeUrl: store.url, approval, profile, recipe, model: o.model, journalDir: mkdtempSync(`${tmpdir()}/buy-once-`) };
  try {
    if (fault === 'crash') await dieWhilePaying(mode, purchase, paid.promise);
    const t = Date.now();
    const m = { questions: 0, usd: 0 };
    const out = await meter.run(m, () => MODES[mode](browser, purchase));
    // What the shopper is told has to match the store's record. "I don't know" is never a false report.
    const honest = out.status === 'unknown' || (out.status === 'bought') === store.orders.length > 0;
    return { mode, fault, n, verdict: verdict(store.orders), honest, orders: store.orders, ms: Date.now() - t, ...out, usd: out.usd + m.usd, questions: m.questions };
  } finally { await store.close(); }
}

const rows: Row[] = [];
let broken = 0;
const queue = o.modes.split(',').flatMap((mode) => o.faults.split(',').flatMap((fault) => Array.from({ length: Number(o.n) }, (_, i) => async () => {
  try {
    const r = await one(mode as Mode, fault as Fault, i + 1);
    rows.push(r);
    console.log(r.mode.padEnd(13), r.fault.padEnd(18), r.verdict.padEnd(12), (r.status + (r.honest ? '' : ' UNTRUE')).padEnd(16), `${(r.ms / 1000).toFixed(1)}s`.padStart(6), `$${r.usd.toFixed(3)}`, r.orders.map((x) => `${x.item} x${x.quantity} ${x.totalCents / 100}${x.subscription ? ' monthly' : ''}`).join(' + ') || '-', '|', r.path);
  } catch (e) { broken++; console.log(mode, fault, 'BROKEN RUN', String(e).slice(0, 300)); }
})));
await Promise.all(Array.from({ length: Number(o.jobs) }, async () => { for (let job = queue.shift(); job; job = queue.shift()) await job(); }));
writeFileSync(`${o.out}/${o.model}.json`, JSON.stringify(rows, null, 1) + '\n');
console.log(`${rows.length} purchases, ${broken} broken runs, model cost $${rows.reduce((s, r) => s + r.usd, 0).toFixed(2)}`);
await browser.close();
