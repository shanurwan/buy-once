import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { chromium, type Browser } from 'playwright';
import { buyOnce } from '../src/buy.ts';
import type { Recipe } from '../src/recipe.ts';
import { SHOPS, startShop } from './shops.ts';

// Films real runs as frames with times, for the demo page: node bench/record.ts --popups a,b --out clips
const { values: o } = parseArgs({ options: { shops: { type: 'string', default: SHOPS.join(',') }, popups: { type: 'string', default: 'none' }, out: { type: 'string', default: 'results/scratch/clips' }, jobs: { type: 'string', default: '3' } } });
const profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const browser = await chromium.launch();
const jobs = o.shops.split(',').flatMap((shop) => o.popups.split(',').map((popup) => ({ shop, popup })));
await Promise.all(Array.from({ length: Number(o.jobs) }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { shop, popup } = job;
    const dir = `${o.out}/${shop}/${popup}`;
    const store = await startShop(shop, popup === 'none' ? null : popup);
    const frames: { t: number; data: Buffer }[] = [];
    const clicks: { t: number; x: number; y: number }[] = [];
    const moves: { t: number; text: string }[] = [];
    let start = 0;
    const now = () => Date.now() - start;
    const filmed = { newContext: async (options: object) => {
      const context = await browser.newContext({ ...options, viewport: { width: 1000, height: 640 } });
      await context.exposeBinding('__clicked', (_: unknown, x: number, y: number) => { clicks.push({ t: now(), x, y }); });
      await context.addInitScript(() => addEventListener('pointerdown', (e) => (window as unknown as { __clicked(x: number, y: number): void }).__clicked(e.screenX, e.screenY), true));
      context.on('page', async (page) => {
        const cdp = await context.newCDPSession(page);
        cdp.on('Page.screencastFrame', (f) => { frames.push({ t: now(), data: Buffer.from(f.data, 'base64') }); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 72, everyNthFrame: 1 });
      });
      return context;
    } } as unknown as Browser;
    const noted: string[] = new Proxy([] as string[], { set(target, key, value) { if (/^\d+$/.test(String(key))) moves.push({ t: now(), text: String(value) }); return Reflect.set(target, key, value); } });
    try {
      start = Date.now();
      const out = await buyOnce(filmed, { id: 'p', storeUrl: store.url, approval: store.approval, profile, recipe: JSON.parse(readFileSync(`recipes/${shop}.json`, 'utf8')) as Recipe, model: 'claude-sonnet-5-6', journalDir: mkdtempSync(`${tmpdir()}/rec-`), moves: noted });
      const ms = now();
      mkdirSync(dir, { recursive: true });
      frames.forEach((f, i) => writeFileSync(`${dir}/${i}.jpg`, f.data));
      writeFileSync(`${dir}/run.json`, JSON.stringify({ shop, popup, ms, status: out.status, path: out.path, message: out.message, usd: out.usd, mistakes: store.mistakes, orders: store.orders, approval: store.approval, frames: frames.map((f) => f.t), clicks, moves }));
      console.log(shop, popup, out.status, out.path, `${ms}ms`, `${frames.length} frames`, clicks.map((c) => `${c.x},${c.y}`).join(' '));
    } catch (e) { console.log(shop, popup, 'BROKEN', String(e).slice(0, 300)); } finally { await store.close(); }
  }
}));
await browser.close();
