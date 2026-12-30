import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as playwright from 'playwright';
import { openSession } from '../src/exit.ts';

// A route handler holds a payment, and its process is killed. Does the browser send the payment anyway?
// node bench/held.ts          needs all three browsers: npx playwright install
const N = 10;
const ENGINES = ['chromium', 'webkit', 'firefox'] as const;
const [engine, session, url] = process.argv.slice(2);

if (url) {
  const browser = await playwright[engine as (typeof ENGINES)[number]].launch();
  const context = session === 'exit' ? await openSession(browser) : await browser.newContext();
  await context.route('**/*', (route) => { if (route.request().method() === 'POST') process.kill(process.pid, 'SIGKILL'); else void route.continue(); });
  const page = await context.newPage();
  await page.goto(url);
  await page.click('button', { noWaitAfter: true, timeout: 5000 });
  await page.waitForTimeout(10_000);
} else {
  const rows = await Promise.all(ENGINES.flatMap((e) => ['plain', 'exit'].map(async (s) => {
    let killed = 0;
    let paid = 0;
    for (let i = 0; i < N; i++) {
      const store = http.createServer((req, res) => {
        if (req.method === 'POST') paid++;
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<form method="post" action="/order"><button>Pay</button></form>');
      }).listen(0, '127.0.0.1');
      await once(store, 'listening');
      const child = spawn(process.execPath, [import.meta.filename, e, s, `http://127.0.0.1:${(store.address() as AddressInfo).port}/`], { stdio: 'inherit' });
      const [, signal] = (await once(child, 'exit')) as [number | null, string | null];
      if (signal === 'SIGKILL') killed++;
      await new Promise((r) => setTimeout(r, 1500));
      store.closeAllConnections();
      store.close();
    }
    return { browser: e, session: s, killedWhileHolding: killed, paymentsThatArrived: paid };
  })));
  console.table(rows);
  mkdirSync('results/2026-12-30-crashes', { recursive: true });
  writeFileSync('results/2026-12-30-crashes/held-payments.json', JSON.stringify({ playwright: '1.57.0', system: process.platform, rows }, null, 1) + '\n');
}
