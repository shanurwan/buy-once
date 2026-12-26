import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { chromium } from 'playwright';
import { z } from 'zod';
import { buyOnce, type Purchase } from './buy.ts';
import type { Approval } from './gate.ts';
import type { Profile, Recipe } from './recipe.ts';

const STORE_URL = process.env.STORE_URL ?? 'http://127.0.0.1:4100';
const HOME = process.env.BUY_ONCE_HOME ?? `${homedir()}/.buy-once`;
const recipe = JSON.parse(readFileSync(new URL('../recipes/northfold.json', import.meta.url), 'utf8')) as Recipe;
const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const shipTo = `${profile.name}, ${profile.address}, ${profile.city}, ${profile.state} ${profile.zip}`;

type Saved = { id: string; approval: Approval };
const file = (id: string) => `${HOME}/${id}.json`;
const text = (value: string, isError = false) => ({ content: [{ type: 'text' as const, text: value }], isError });

const server = new McpServer({ name: 'buy-once', version: '0.1.0' }, {
  instructions: 'Buys from a store whose checkout was learned before. The person approves each purchase in their own client. If a purchase was interrupted or its result is unknown, call resume_purchase with its id. Calling buy again would be a second purchase.',
});

async function pay({ id, approval }: Saved) {
  const browser = await chromium.launch({ headless: process.env.SHOW_BROWSER !== '1' });
  try {
    const purchase: Purchase = { id, storeUrl: STORE_URL, approval, profile, recipe, journalDir: HOME, model: process.env.MODEL ?? 'claude-sonnet-5-6' };
    const { status, message, path } = await buyOnce(browser, purchase);
    return text(`Status: ${status}\nPurchase id: ${id}\nHow: ${path}\n\n${message}`);
  } catch (e) {
    return text(`The purchase stopped: ${(e as Error).message}\nCall resume_purchase with id ${id}. It will not pay twice.`, true);
  } finally { await browser.close(); }
}

server.registerTool('buy', {
  description: 'Buy one kind of item. The person is asked to approve the item, the quantity, the terms and the most it may cost.',
  inputSchema: { item: z.string().describe('Exact product name'), quantity: z.number().int().min(1).max(20), subscription: z.boolean().describe('True only if the person asked for repeated deliveries'), max_total_usd: z.number().positive().describe('The most to spend, with shipping and fees') },
  annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true },
}, async ({ item, quantity, subscription, max_total_usd }) => {
  if (!server.server.getClientCapabilities()?.elicitation) return text('Nothing was bought. This client cannot ask the person for approval, and a model cannot approve a purchase for them.', true);
  const answer = await server.server.elicitInput({
    message: `Buy ${quantity} x ${item} from ${STORE_URL}?\n${subscription ? 'This is a SUBSCRIPTION and will be charged again.' : 'One-time purchase.'}\nAt most $${max_total_usd.toFixed(2)}, with shipping and fees.\nShip to ${shipTo}.`,
    requestedSchema: { type: 'object', properties: { approve: { type: 'boolean', title: 'Approve this purchase', default: false } }, required: ['approve'] },
  });
  if (answer.action !== 'accept' || answer.content?.approve !== true) return text('Nothing was bought. The person did not approve it.');
  const saved: Saved = { id: randomUUID(), approval: { item, quantity, recurring: subscription, maxTotalCents: Math.round(max_total_usd * 100), shipTo } };
  mkdirSync(HOME, { recursive: true });
  writeFileSync(file(saved.id), JSON.stringify(saved));
  return pay(saved);
});

server.registerTool('resume_purchase', {
  description: 'Continue a purchase that was approved before and then interrupted, or find out what became of it. It never pays twice.',
  inputSchema: { purchase_id: z.uuid() },
  annotations: { idempotentHint: true, openWorldHint: true },
}, async ({ purchase_id }) => (existsSync(file(purchase_id)) ? pay(JSON.parse(readFileSync(file(purchase_id), 'utf8')) as Saved) : text('There is no purchase with that id.', true)));

await server.connect(new StdioServerTransport());
