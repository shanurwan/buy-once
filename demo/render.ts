import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

// Draws the video frame by frame from the filmed purchases. See demo/make.sh.
const FPS = 10;
const file = 'demo/out/scenes.js';
const scenes = JSON.parse(readFileSync(file, 'utf8').replace(/^window\.SCENES = /, '').replace(/;\s*$/, '')) as Record<string, Record<string, { frames?: number }>>;
for (const [name, sides] of Object.entries(scenes)) for (const [side, v] of Object.entries(sides)) v.frames = readdirSync(`demo/out/${name}.${side}`).length;
writeFileSync(file, `window.SCENES = ${JSON.stringify(scenes, null, 1)};\n`);

type Row = { mode: string; fault: string; result: string; ms: number };
const rows = (dir: string) => (JSON.parse(readFileSync(`results/${dir}/claude-sonnet-5-6.json`, 'utf8')) as { rows: Row[] }).rows;
const all = rows('2026-12-26');
const timed = rows('2026-12-26-one-at-a-time');
const median = (x: number[]) => x.sort((a, b) => a - b)[Math.floor(x.length / 2)]!;
const names = { 'model-only': 'A model drives every purchase', 'plain-replay': 'Replay with no checks', 'checked-replay': 'Replay, model if the payment page differs', 'buy-once': 'buy-once' };
const table = Object.entries(names).map(([mode, name]) => {
  const count = (r: string) => all.filter((x) => x.mode === mode && x.result === r).length;
  return { name, us: mode === 'buy-once', correct: count('correct'), unsure: count('unsure'), wrong: count('wrong'), time: `${(median(timed.filter((x) => x.mode === mode && x.fault === 'none').map((x) => x.ms)) / 1000).toFixed(1)} s` };
});
writeFileSync('demo/out/results.js', `window.RESULTS = ${JSON.stringify(table)};\n`);

mkdirSync('demo/out/frames', { recursive: true });
const browser = await chromium.launch();
const pages = await Promise.all(Array.from({ length: 6 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`file://${process.cwd()}/demo/stage.html`);
  return page;
}));
const total = await pages[0]!.evaluate(() => (window as unknown as { TOTAL: number }).TOTAL * 10);
let next = 0;
await Promise.all(pages.map(async (page) => {
  for (let n = next++; n < total; n = next++) {
    await page.evaluate((t) => (window as unknown as { render: (t: number) => Promise<void> }).render(t), n / FPS);
    await page.screenshot({ path: `demo/out/frames/${String(n + 1).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 92 });
  }
}));
await browser.close();
console.log(`${total} frames`);
