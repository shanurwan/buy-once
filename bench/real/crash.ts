import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import type { Outcome, Purchase } from '../../src/buy.ts';
import { Journal } from '../../src/journal.ts';
import { MODELS } from '../../src/models.ts';
import type { Recipe } from '../../src/recipe.ts';
import { shipTo, shopper } from '../../src/stores.ts';
import { SHOPS } from './shops.ts';

// test/crash.test.ts at the real shops: kill the buyer at every moment around every write, then start it again.
// The orders are counted afterwards in each shop's own database: orders.sh.
const { values: o } = parseArgs({ options: { shops: { type: 'string', default: Object.keys(SHOPS).join(',') }, out: { type: 'string', default: 'results/scratch/real' } } });
mkdirSync(o.out, { recursive: true });

async function work(purchase: Purchase, dieAt?: number): Promise<Omit<Outcome, 'events'> | 'died'> {
  const child = spawn(process.execPath, [...(dieAt ? ['--import', './test/die-at.ts'] : []), 'src/worker.ts', 'buy-once', JSON.stringify(purchase)], { env: { ...process.env, DIE_AT: String(dieAt), DIE_IN: purchase.journalDir }, stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  child.stdout.on('data', (d) => { said += d; });
  const [, signal] = (await once(child, 'close')) as [number | null, string | null];
  if (signal === 'SIGKILL') return 'died';
  return JSON.parse(said.trim().split('\n').at(-1)!) as Outcome;
}

await Promise.all(o.shops.split(',').map(async (shop) => {
  const { url, item, maxTotalCents } = SHOPS[shop]!;
  const profile = shopper();
  const recipe = JSON.parse(readFileSync(`recipes/${shop}.json`, 'utf8')) as Recipe;
  const rows = [];
  for (let moment = 1; ; moment++) {
    const purchase: Purchase = { id: 'p', storeUrl: url, approval: { item, quantity: 1, recurring: false, maxTotalCents, shipTo: shipTo(profile) }, profile, recipe, model: MODELS.shopper, journalDir: mkdtempSync(`${tmpdir()}/crash-`) };
    const startedAt = new Date();
    const first = await work(purchase, moment);
    if (first !== 'died') { rows.push({ shop, moment, startedAt, endedAt: new Date(), died: false, ...first }); break; }
    const journal = new Journal(purchase.journalDir, purchase.id);
    const onDisk = journal.last();
    journal.close();
    const second = await work(purchase).catch((e: Error) => ({ status: 'broken', message: e.message, path: '' }));
    rows.push({ shop, moment, startedAt, endedAt: new Date(), died: true, onDisk, ...(second as object) });
    console.log(shop.padEnd(12), 'killed at', moment, '| on disk:', onDisk ? (onDisk.outcome ?? 'sent') : 'nothing', '| restarted:', (second as Outcome).status, (second as Outcome).path, '|', (second as Outcome).message.slice(0, 160));
    writeFileSync(`${o.out}/crash-${shop}.json`, JSON.stringify(rows, null, 1) + '\n');
  }
  writeFileSync(`${o.out}/crash-${shop}.json`, JSON.stringify(rows, null, 1) + '\n');
  console.log(shop, 'done,', rows.length - 1, 'moments');
}));
