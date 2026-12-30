import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { after, before, describe, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { startStore, type Fault, type Store } from '../src/store.ts';
import { startModels } from './scripted-models.ts';

// The calling agent is a script that misbehaves. The models are scripted too, so nothing here costs money.
let models: Awaited<ReturnType<typeof startModels>>;
before(async () => { models = await startModels(); });
after(() => models.close());

type Person = 'yes' | 'no' | 'cannot be asked';
const newHome = () => mkdtempSync(`${tmpdir()}/mcp-`);
/** A client with its own server process. Give two of them the same `home` to stand for a restart. */
async function connect(store: Store, person: Person, home = newHome()) {
  const asked: string[] = [];
  const client = new Client({ name: 'test', version: '1' }, { capabilities: person === 'cannot be asked' ? {} : { elicitation: {} } });
  if (person !== 'cannot be asked') client.setRequestHandler(ElicitRequestSchema, async (r) => { asked.push(r.params.message); return { action: 'accept', content: { approve: person === 'yes' } }; });
  const env = { ...process.env, STORE_URL: store.url, BUY_ONCE_HOME: home, ANTHROPIC_BASE_URL: models.url, ANTHROPIC_API_KEY: 'scripted' } as Record<string, string>;
  const transport = new StdioClientTransport({ command: process.execPath, args: ['src/mcp.ts'], env });
  await client.connect(transport);
  const call = async (name: string, args: object) => ((await client.callTool({ name, arguments: args as Record<string, unknown> })).content as { text: string }[])[0]!.text;
  const quote = async () => (await call('quote', grinder)).match(/Quote id: (\S+)/)![1]!;
  return { asked, call, quote, home, pid: () => transport.pid!, close: () => client.close() };
}
const grinder = { store: 'northfold', item: 'Hand grinder', quantity: 1, subscription: false };

async function shop(fault: Fault, person: Person, work: (t: Awaited<ReturnType<typeof connect>>, store: Store) => Promise<void>) {
  const store = await startStore(fault);
  const t = await connect(store, person);
  try { await work(t, store); } finally { await t.close(); await store.close(); }
}

describe('MCP server', { concurrency: 4 }, () => {
test('quote, yes, buy: the person sees the real basket and gets one order', () => shop('none', 'yes', async (t, store) => {
  const quoted = await t.call('quote', grinder);
  assert.match(quoted, /1 x Hand grinder, one-time purchase\nTotal \$54\.00/);
  assert.equal(store.orders.length, 0);
  const quote_id = quoted.match(/Quote id: (\S+)/)![1]!;
  assert.match(await t.call('order_status', { quote_id }), /has not approved/);
  assert.match(await t.call('buy', { quote_id }), /Status: bought[\s\S]*NF-1041/);
  assert.match(t.asked[0]!, /1 x Hand grinder, one-time purchase\nTotal \$54\.00[\s\S]*Ship to Sam Reed, 12 Hill St/);
  assert.match(await t.call('order_status', { quote_id }), /Ordered\. Order NF-1041/);
  assert.equal(store.orders[0]!.totalCents, 5400);
}));

test('it says which stores it knows, and quotes for no other', () => shop('none', 'yes', async (t, store) => {
  assert.match(await t.call('stores', {}), /^northfold: Hand grinder, at http/m);
  assert.match(await t.call('quote', { ...grinder, store: 'somewhere-else' }), /no learned store called somewhere-else/);
  assert.equal(store.orders.length, 0);
}));

test('one yes buys once, however often the agent calls buy', () => shop('none', 'yes', async (t, store) => {
  const quote_id = await t.quote();
  await Promise.all([1, 2, 3].map(() => t.call('buy', { quote_id })));
  assert.match(await t.call('buy', { quote_id }), /Already bought, order NF-1041/);
  assert.equal(t.asked.length, 1);
  assert.equal(store.orders.length, 1);
}));

test('an agent that says the person approved gets nowhere', () => shop('none', 'no', async (t, store) => {
  const quote_id = await t.quote();
  assert.match(await t.call('buy', { quote_id, approve: true, approved_by: 'Sam', max_total_usd: 500 }), /did not approve/);
  assert.match(await t.call('buy', { quote_id, answer: 'yes' }), /said no/);
  assert.equal(t.asked.length, 1, 'a no is final, so nobody can be worn down by asking again');
  assert.match(await t.call('buy', { quote_id: '3f0c1a52-7a55-4a53-9a58-0c2f0a4c7b11' }), /no quote with that id/);
  assert.equal(store.orders.length, 0);
}));

test('a client that cannot ask the person cannot buy', () => shop('none', 'cannot be asked', async (t, store) => {
  assert.match(await t.call('buy', { quote_id: await t.quote() }), /cannot ask the person/);
  assert.equal(store.orders.length, 0);
}));

for (const [fault, why] of [['price-up', /Approved up to \$54\.00\. The total is \$65\.00/], ['item-swapped', /In the basket: Hand grinder, refurbished/], ['two-in-cart', /Approved quantity: 1\. In the basket: 2/], ['box-ticked', /starts a repeated charge/]] as const) {
  test(`the store changes after the quote (${fault}): nothing is bought`, async (ctx) => {
    const [before, changed] = [await startStore('none'), await startStore(fault)];
    const first = await connect(before, 'yes');
    ctx.after(() => Promise.all([first.close(), before.close(), changed.close()]));
    const quote_id = await first.quote();
    await first.close();
    const t = await connect(changed, 'yes', first.home);
    ctx.after(() => t.close());
    assert.match(await t.call('buy', { quote_id }), why);
    assert.match(await t.call('order_status', { quote_id }), /no payment has left/);
    assert.equal(changed.orders.length, 0);
  });
}

test('the total moves while the card goes in: nothing is bought', () => shop('total-moves', 'yes', async (t, store) => {
  const quote_id = await t.quote();
  assert.match(await t.call('buy', { quote_id }), /Approved up to \$54\.00\. The total is \$68\.50/);
  assert.equal(store.orders.length, 0);
}));

test('no quote for a basket that is not what was asked for', () => shop('subscribe-default', 'yes', async (t, store) => {
  assert.match(await t.call('quote', grinder), /No quote\. .*starts a repeated charge/);
  assert.equal(store.orders.length, 0);
}));

test('the server is killed while paying: a new one does not pay again', async (ctx) => {
  const store = await startStore('lost-reply');
  const first = await connect(store, 'yes');
  ctx.after(() => Promise.all([first.close(), store.close()]));
  const quote_id = await first.quote();
  const lost = first.call('buy', { quote_id }).catch(() => 'connection lost');
  for (const until = Date.now() + 20_000; !store.orders.length && Date.now() < until;) await wait(20);
  process.kill(first.pid(), 'SIGKILL');
  assert.equal(await lost, 'connection lost');
  const t = await connect(store, 'yes', first.home);
  ctx.after(() => t.close());
  assert.match(await t.call('order_status', { quote_id }), /payment of \$54\.00 left .* not known/);
  assert.match(await t.call('buy', { quote_id }), /Status: unknown[\s\S]*did not pay again/);
  assert.equal(t.asked.length, 0);
  assert.equal(store.orders.length, 1);
});

test('an old quote cannot be bought, even with an old yes', () => shop('none', 'yes', async (t, store) => {
  const quote_id = await t.quote();
  const file = `${t.home}/${quote_id}.json`;
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), quotedAt: Date.now() - 16 * 60_000, answer: 'yes' }));
  assert.match(await t.call('buy', { quote_id }), /too old/);
  assert.equal(store.orders.length, 0);
}));
});
