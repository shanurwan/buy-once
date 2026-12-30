import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

// What the browser does with a payment that a route handler is holding, when the process behind that handler is killed.
const worker = (session: string, url: string) => `
  import { chromium } from 'playwright';
  import { openSession } from './src/exit.ts';
  const browser = await chromium.launch();
  const context = await (${session});
  await context.route('**/*', (route) => { if (route.request().method() === 'POST') process.kill(process.pid, 'SIGKILL'); else route.continue(); });
  const page = await context.newPage();
  await page.goto('${url}');
  await page.click('button', { noWaitAfter: true });
  await page.waitForTimeout(10_000);`;

async function killWhileHolding(session: string) {
  let paid = 0;
  const store = http.createServer((req, res) => {
    if (req.method === 'POST') paid++;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<form method="post" action="/order"><button>Pay</button></form>');
  }).listen(0, '127.0.0.1');
  await once(store, 'listening');
  const child = spawn(process.execPath, ['--input-type=module', '-e', worker(session, `http://127.0.0.1:${(store.address() as AddressInfo).port}/`)], { stdio: ['ignore', 'ignore', 'inherit'] });
  const [, signal] = await once(child, 'exit');
  assert.equal(signal, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 1500));
  store.closeAllConnections();
  store.close();
  return paid;
}

test('a payment held by a worker that is killed does not leave', async () => {
  assert.equal(await killWhileHolding('browser.newContext()'), 1, 'if this is 0, the browser has stopped sending what it was holding, and exit.ts may go');
  assert.equal(await killWhileHolding('openSession(browser)'), 0);
});
