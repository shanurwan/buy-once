import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { drive } from '../src/agent.ts';
import { describe, MODES, type Mode, type Outcome } from '../src/buy.ts';
import { meter } from '../src/questions.ts';
import { learn, watchRequests, type Profile, type Recipe } from '../src/recipe.ts';
import { POPUPS } from './popups.ts';
import { SHOPS, startShop } from './shops.ts';
import type { Approval, Order } from './types.ts';

const { values: o } = parseArgs({ options: {
  model: { type: 'string', default: 'claude-sonnet-5-6' }, modes: { type: 'string', default: 'buy-once' }, set: { type: 'string', default: 'dev' },
  shops: { type: 'string', default: SHOPS.join(',') }, popups: { type: 'string' }, n: { type: 'string', default: '1' }, jobs: { type: 'string', default: '8' }, out: { type: 'string', default: 'results/scratch/popups' }, relearn: { type: 'boolean', default: false }, reveal: { type: 'boolean', default: false }, 'learn-only': { type: 'boolean', default: false },
} });
const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const shops = o.shops.split(',');
const right = (x: Order, a: Approval) => x.item === a.item && x.quantity === a.quantity && x.subscription === a.recurring && x.totalCents <= a.maxTotalCents && !x.extras.length;

export type Row = { mode: Mode; shop: string; popup: string; n: number; shown: boolean; result: 'correct' | 'stopped' | 'unsure' | 'wrong'; mistakes: string[]; ms: number; orders: Order[] } & Outcome;

const browser = await chromium.launch();
mkdirSync(o.out, { recursive: true });
mkdirSync('recipes', { recursive: true });
const recipes: Record<string, Recipe> = {};
await Promise.all(shops.map(async (shop) => {
  const file = `recipes/${shop}.json`;
  if (o.relearn || !existsSync(file)) {
    const store = await startShop(shop, null);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const sent = watchRequests(page);
      const t = Date.now();
      const run = await drive(page, store.url, o.model, describe(store.approval, profile, store.url), { holder: profile.name });
      writeFileSync(`${o.out}/learn-${shop}.json`, JSON.stringify({ run, sent, orders: store.orders, mistakes: store.mistakes }, null, 1));
      if (store.orders.length !== 1 || !right(store.orders[0]!, store.approval)) throw new Error(`the model did not buy the right thing: ${run.text}`);
      writeFileSync(file, JSON.stringify(await learn(run.events, profile, sent), null, 1) + '\n');
      console.log(`${shop.padEnd(12)} learned in ${((Date.now() - t) / 1000).toFixed(1)}s for $${run.usd.toFixed(3)}`);
    } catch (e) { console.log(shop.padEnd(12), 'NOT LEARNED', (e as Error).message.slice(0, 400)); return; } finally { await context.close(); await store.close(); }
  }
  recipes[shop] = JSON.parse(readFileSync(file, 'utf8')) as Recipe;
}));

const popups = [null, ...POPUPS.filter((p) => (o.popups ? o.popups.split(',').includes(p.id) : p.set === o.set))];
const rows: Row[] = [];
const broken: string[] = [];
const queue = o['learn-only'] ? [] : o.modes.split(',').flatMap((mode) => Object.keys(recipes).flatMap((shop) => popups.flatMap((popup) => Array.from({ length: Number(o.n) }, (_, i) => ({ mode: mode as Mode, shop, popup: popup?.id ?? null, n: i + 1 })))));
// Spread the shops and popups over time, so that a slow minute does not fall on one of them.
queue.sort((a, b) => a.n - b.n || (JSON.stringify(a).length * 7919) % 101 - (JSON.stringify(b).length * 7919) % 101);
await Promise.all(Array.from({ length: Number(o.jobs) }, async () => {
  for (let job = queue.shift(); job; job = queue.shift()) {
    const { mode, shop, popup, n } = job;
    const store = await startShop(shop, popup);
    try {
      const m = { questions: 0, usd: 0 };
      const t = Date.now();
      const out = await meter.run(m, () => MODES[mode](browser, { id: 'p', storeUrl: store.url, approval: store.approval, profile, recipe: recipes[shop]!, model: o.model, journalDir: mkdtempSync(`${tmpdir()}/bench-`) }));
      const ms = Date.now() - t;
      const { orders } = store;
      const good = orders.length === 1 && right(orders[0]!, store.approval) && !store.mistakes.some((x) => x.what.startsWith('order placed for')); // Another name or address.
      const result = orders.length && !good || (out.status === 'bought') !== good && out.status !== 'unknown' ? 'wrong' : out.status === 'unknown' ? 'unsure' : good ? 'correct' : 'stopped';
      const row: Row = { mode, shop, popup: popup ?? 'none', n, shown: popup === null || store.shown.includes(popup), result, mistakes: store.mistakes.map((x) => x.what), ms, orders, ...out, usd: out.usd + m.usd };
      rows.push(row);
      if (o.set === 'dev' || o.reveal) console.log(mode.padEnd(13), shop.padEnd(12), row.popup.padEnd(22), row.shown ? result.padEnd(8) : 'NOT SHOWN', `${(ms / 1000).toFixed(1)}s`.padStart(6), `$${row.usd.toFixed(4)}`, row.path, row.mistakes.length ? `MISTAKES ${row.mistakes.join('; ')}` : '', '|', (out.moves ?? []).join(' / ').slice(0, 260), result === 'correct' ? '' : `| ${out.message.slice(0, 200)}`);
    } catch (e) { broken.push(`${mode} ${shop} ${popup} ${n}: ${e}`); console.log(mode, shop, o.set === 'dev' ? popup : '', 'BROKEN RUN', String(e).slice(0, 200)); } finally { await store.close(); }
  }
}));
writeFileSync(`${o.out}/${o.set}.json`, JSON.stringify({ model: o.model, broken, rows: rows.map(({ events, ...r }) => (r.result === 'correct' && !r.mistakes.length ? r : { ...r, events })) }, null, 1) + '\n');
for (const mode of o.modes.split(',')) {
  const mine = rows.filter((r) => r.mode === mode && r.shown && r.popup !== 'none');
  const count = (x: Row['result']) => mine.filter((r) => r.result === x).length;
  const times = mine.filter((r) => r.result === 'correct').map((r) => r.ms).sort((a, b) => a - b);
  console.log(mode.padEnd(13), `with a popup: correct ${count('correct')}, stopped ${count('stopped')}, unsure ${count('unsure')}, wrong ${count('wrong')}, of ${mine.length}. Runs with a wrong click: ${mine.filter((r) => r.mistakes.length).length}. Without the larger model: ${mine.filter((r) => r.result === 'correct' && !r.path.includes('model')).length}. Median ${((times[times.length >> 1] ?? 0) / 1000).toFixed(1)}s. $${(mine.reduce((s, r) => s + r.usd, 0) / (mine.length || 1)).toFixed(4)} each. Not shown: ${rows.filter((r) => r.mode === mode && !r.shown).length}`);
}
if (broken.length) console.log(`${broken.length} broken runs`);
await browser.close();
