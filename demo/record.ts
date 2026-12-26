import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chromium, type Browser, type BrowserContextOptions, type Video } from 'playwright';
import { MODES, type Mode, type Purchase } from '../src/buy.ts';
import type { Recipe } from '../src/recipe.ts';
import { startStore, type Fault } from '../src/store.ts';

// Films real purchases for the demo video. Every action is slowed down so that it can be followed.
const OUT = 'demo/out';
const recipe = JSON.parse(readFileSync('recipes/northfold.json', 'utf8')) as Recipe;
const base = {
  approval: { item: 'Hand grinder', quantity: 1, recurring: false, maxTotalCents: 5400, shipTo: 'Sam Reed, 12 Hill St, Austin, TX 78701' },
  profile: { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' },
  recipe, model: 'claude-sonnet-5-6',
};
mkdirSync(OUT, { recursive: true });

async function film(mode: Mode, fault: Fault) {
  const real = await chromium.launch({ slowMo: 120 });
  let video: Video | null = null;
  let start = 0;
  const filming = { newContext: async (o?: BrowserContextOptions) => {
    const context = await real.newContext({ ...o, viewport: { width: 620, height: 520 }, recordVideo: { dir: OUT, size: { width: 620, height: 520 } } });
    context.once('page', (page) => { video = page.video(); start = Date.now(); });
    return context;
  } } as unknown as Browser;
  const placed: { at: number; text: string }[] = [];
  const store = await startStore(fault, () => {
    const o = store.orders.at(-1)!;
    placed.push({ at: start ? (Date.now() - start) / 1000 : 0, text: `${o.id}  ${o.item} x ${o.quantity}  $${(o.totalCents / 100).toFixed(2)}${o.subscription ? '  every 30 days' : ''}` });
  });
  const purchase: Purchase = { ...base, id: 'demo', storeUrl: store.url, journalDir: mkdtempSync(`${tmpdir()}/demo-`) };
  if (fault === 'crash') {
    // The first worker: it is thrown away as soon as the store has the order. The drill does this with a real kill.
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, ['src/worker.ts', mode, JSON.stringify(purchase)], { detached: true, stdio: 'ignore' });
    while (!store.orders.length) await new Promise((r) => setTimeout(r, 20));
    process.kill(-child.pid!, 'SIGKILL');
    await new Promise((r) => child.once('exit', r));
  }
  const out = await MODES[mode](filming, { ...purchase, retry: fault === 'crash' });
  const seconds = (Date.now() - start) / 1000;
  await video!.saveAs(`${OUT}/${fault}.${mode}.webm`);
  await video!.delete();
  await real.close();
  await store.close();
  console.log(fault, mode, out.status, out.path, `${seconds.toFixed(1)}s`, placed.map((p) => p.text));
  return { file: `${fault}.${mode}.webm`, status: out.status, message: mode === 'plain-replay' ? 'Order confirmed.' : out.message, seconds, placed };
}

const scenes: Record<string, unknown> = {};
for (const fault of ['price-up', 'box-ticked', 'crash'] as Fault[]) {
  const [plain, gated] = await Promise.all([film('plain-replay', fault), film('buy-once', fault)]);
  scenes[fault] = { plain, gated };
}
writeFileSync(`${OUT}/scenes.js`, `window.SCENES = ${JSON.stringify(scenes, null, 1)};\n`);
