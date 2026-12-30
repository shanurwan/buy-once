import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { buyOnce } from '../../src/buy.ts';
import type { Approval } from '../../src/gate.ts';
import { learnPurchase } from '../../src/learn.ts';
import { MODELS } from '../../src/models.ts';
import { meter, type Meter } from '../../src/questions.ts';
import type { Recipe } from '../../src/recipe.ts';
import { shipTo, shopper } from '../../src/stores.ts';
import { SHOPS } from './shops.ts';

// Shop software that nobody here wrote, each in its own container (setup.sh). Learn one purchase, then repeat it.
// Nothing here says whether a purchase was right: orders.sh reads that from each shop's own database afterwards.
const { values: o } = parseArgs({ options: { shops: { type: 'string', default: Object.keys(SHOPS).join(',') }, n: { type: 'string', default: '0' }, relearn: { type: 'boolean', default: false }, max: { type: 'string' }, tag: { type: 'string', default: 'repeat' }, out: { type: 'string', default: 'results/scratch/real' } } });
const profile = shopper();
mkdirSync(o.out, { recursive: true });
const browser = await chromium.launch();

await Promise.all(o.shops.split(',').map(async (shop) => {
  const { url, item, maxTotalCents } = SHOPS[shop]!;
  const approval: Approval = { item, quantity: 1, recurring: false, maxTotalCents: Number(o.max ?? maxTotalCents), shipTo: shipTo(profile) };
  const file = `recipes/${shop}.json`;
  if (o.relearn || !existsSync(file)) {
    try {
      const t = Date.now();
      const { recipe, run } = await learnPurchase(browser, url, approval, profile, MODELS.shopper, (r, sent) => writeFileSync(`${o.out}/learn-${shop}.json`, JSON.stringify({ run: r, sent }, null, 1)));
      writeFileSync(file, JSON.stringify(recipe, null, 1) + '\n');
      console.log(shop, 'learned in', ((Date.now() - t) / 1000).toFixed(1), 's,', run.events.length, 'actions');
    } catch (e) { console.log(shop, 'NOT LEARNED', (e as Error).message.slice(0, 600)); return; }
  }
  const recipe = JSON.parse(readFileSync(file, 'utf8')) as Recipe;
  const rows = [];
  for (let n = 1; n <= Number(o.n); n++) {
    const m: Meter = { questions: 0, usd: 0, ms: 0 };
    const at = new Date();
    const purchase = { id: 'p', storeUrl: url, approval, profile, recipe, model: MODELS.shopper, journalDir: mkdtempSync(`${tmpdir()}/real-`) };
    const { events: _, ...out } = await meter.run(m, () => buyOnce(browser, purchase)).catch((e: Error) => ({ status: 'broken' as const, message: e.message, usd: 0, path: '', moves: [], events: [] }));
    const row = { shop, tag: o.tag, n, at, ms: Date.now() - at.getTime(), waitedForModelMs: m.ms, questions: m.questions, ...out };
    rows.push(row);
    console.log(shop.padEnd(12), o.tag, n, row.status.padEnd(10), `${(row.ms / 1000).toFixed(1)}s`, `of which ${(m.ms! / 1000).toFixed(1)}s model`, `${row.questions} questions`, row.path, '|', row.message.slice(0, 250), '|', (row.moves ?? []).join(' / ').slice(0, 300));
  }
  if (rows.length) writeFileSync(`${o.out}/${o.tag}-${shop}.json`, JSON.stringify(rows, null, 1) + '\n');
}));
await browser.close();
