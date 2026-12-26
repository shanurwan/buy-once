import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { startStore, type Fault } from '../src/store.ts';

async function connect(fault: Fault, approve: boolean | null) {
  const store = await startStore(fault);
  const asked: string[] = [];
  const client = new Client({ name: 'test', version: '1' }, { capabilities: approve === null ? {} : { elicitation: {} } });
  if (approve !== null) client.setRequestHandler(ElicitRequestSchema, async (r) => { asked.push(r.params.message); return { action: 'accept', content: { approve } }; });
  const env = { ...process.env, STORE_URL: store.url, BUY_ONCE_HOME: mkdtempSync(`${tmpdir()}/mcp-`) } as Record<string, string>;
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/mcp.ts'], env }));
  const call = async (name: string, args: object) => ((await client.callTool({ name, arguments: args as Record<string, unknown> })).content as { text: string }[])[0]!.text;
  return { store, asked, call, close: async () => { await client.close(); await store.close(); } };
}
const grinder = { item: 'Hand grinder', quantity: 1, subscription: false, max_total_usd: 54 };

test('the person says no: nothing is bought', async () => {
  const t = await connect('none', false);
  assert.match(await t.call('buy', grinder), /did not approve/);
  assert.match(t.asked[0]!, /At most \$54\.00/);
  assert.equal(t.store.orders.length, 0);
  await t.close();
});

test('a client that cannot ask the person cannot buy', async () => {
  const t = await connect('none', null);
  assert.match(await t.call('buy', grinder), /cannot ask the person/);
  assert.equal(t.store.orders.length, 0);
  await t.close();
});

test('approved, the reply is lost, resumed: one order', { skip: !process.env.ANTHROPIC_API_KEY && 'needs ANTHROPIC_API_KEY' }, async () => {
  const t = await connect('lost-reply', true);
  const first = await t.call('buy', grinder);
  assert.match(first, /Status: bought[\s\S]*NF-1041/);
  const id = first.match(/Purchase id: (\S+)/)![1]!;
  assert.match(await t.call('resume_purchase', { purchase_id: id }), /Already bought, order NF-1041/);
  assert.equal(t.asked.length, 1);
  assert.equal(t.store.orders.length, 1);
  await t.close();
});
