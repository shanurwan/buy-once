import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { browserTools } from '../src/browser.ts';
import type { Gate } from '../src/gate.ts';

test('looking for a lost order: no logging in, no guessing of order numbers', async (t) => {
  const asked: string[] = [];
  const store = http.createServer((req, res) => {
    asked.push(req.url!);
    res.writeHead(200, { 'content-type': 'text/html' }).end('<a href="/track">Track an order</a><form><label>Email <input id="mail"></label><label>Password <input type="password" id="pass"></label></form>');
  }).listen(0, '127.0.0.1');
  await once(store, 'listening');
  const url = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); store.close(); });
  const page = await browser.newPage();
  let pending = true;
  const gate = { pending: () => pending, revoke() {} } as unknown as Gate;
  const tools = browserTools(page, url, () => {}, gate);
  const open = (path: string) => tools.browser_navigate.execute!({ url: url + path }, {} as never) as Promise<string>;

  const home = await open('/');
  assert.match(await open('/order/1041'), /^Refused/);
  assert.match(await open('/login'), /^Refused/);
  assert.match(await open('/track'), /Track an order/); // The page links to it.
  assert.deepEqual(asked.filter((u) => u !== '/favicon.ico'), ['/', '/track']);

  const refs = Object.fromEntries([...home.matchAll(/textbox "(\w+)".*?\[ref=(\w+)\]/g)].map((m) => [m[1], m[2]!]));
  const said = await tools.browser_fill.execute!({ fields: [{ ref: refs.Email!, value: 'sam@example.com' }, { ref: refs.Password!, value: 'admin' }] }, {} as never) as string;
  assert.match(said, /Filled 1 of 2 fields.*This is a password/);
  assert.equal(await page.inputValue('#pass'), '');

  pending = false; // Before anything was paid, a shop page may be opened directly.
  assert.match(await open('/checkout'), /Track an order/);
});

test('a model that cannot be reached is an answer, not a crash', async (t) => {
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9/v1';
  process.env.ANTHROPIC_API_KEY = 'scripted';
  const { drive } = await import('../src/agent.ts'); // After the address of the models is set.
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const run = await drive(await browser.newPage(), 'http://127.0.0.1:9', 'claude-sonnet-5-6', 'Buy a grinder.');
  assert.equal(run.status, 'unknown');
  assert.match(run.text, /^The model stopped: /);
});
