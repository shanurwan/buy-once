import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { chromium, type Browser } from 'playwright';
import { z } from 'zod';
import { buyOnce, quote } from './buy.ts';
import type { Approval } from './gate.ts';
import { Journal } from './journal.ts';
import { MODELS } from './models.ts';
import { HOME, shipTo, shopper, stores } from './stores.ts';

/** How long a quote, and a yes to it, can start a payment. */
const VALID_MS = 15 * 60_000;
/** People take longer to answer than programs do. */
const ANSWER_MS = 10 * 60_000;
/** STORE_URL is for tests, where the store gets a new address every time. */
const urlOf = (recipe: { store: { url: string } }) => process.env.STORE_URL ?? recipe.store.url;
const profile = shopper();

/** One quote is one purchase, with one journal. That is why buying the same quote again cannot pay again. */
type Quote = { id: string; store: string; quotedAt: number; approval: Approval; answer?: 'yes' | 'no' };
const file = (id: string) => `${HOME}/${id}.json`;
const lastPayment = (id: string) => { const j = new Journal(HOME, id); try { return j.last(); } finally { j.close(); } };
const load = (id: string) => (existsSync(file(id)) ? (JSON.parse(readFileSync(file(id), 'utf8')) as Quote) : null);
const save = (q: Quote) => { mkdirSync(HOME, { recursive: true }); writeFileSync(`${file(q.id)}.new`, JSON.stringify(q)); renameSync(`${file(q.id)}.new`, file(q.id)); };

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const basket = (a: Approval) => `${a.quantity} x ${a.item}, ${a.recurring ? 'as a SUBSCRIPTION that will be charged again' : 'one-time purchase'}\nTotal ${usd(a.maxTotalCents)}, with shipping and fees\nShip to ${a.shipTo}`;
const text = (value: string, isError = false) => ({ content: [{ type: 'text' as const, text: value }], isError });
const NO_QUOTE = text('There is no quote with that id. Call quote first.', true);

async function withBrowser<T>(work: (b: Browser) => Promise<T>) {
  const browser = await chromium.launch({ headless: process.env.SHOW_BROWSER !== '1' });
  try { return await work(browser); } finally { await browser.close(); }
}

const server = new McpServer({ name: 'buy-once', version: '0.1.0' }, {
  instructions: 'Buys from stores whose checkout was learned before. Call stores to see which, then quote, then buy with the quote id. The person approves the real basket and total in their own client; you cannot approve for them. If you lose the answer to buy, call order_status. Never get a new quote to retry a purchase whose result you do not know: a new quote is a new purchase.',
});

type Reply = Awaited<ReturnType<typeof server.server.elicitInput>> | null;
const asking = new Map<string, Promise<Reply>>();
/** One question per quote, even if the agent calls buy several times at once. */
function ask(q: Quote, url: string) {
  if (!asking.has(q.id)) asking.set(q.id, server.server.elicitInput({
    message: `Buy this from ${url}?\n${basket(q.approval)}`,
    requestedSchema: { type: 'object', properties: { approve: { type: 'boolean', title: 'Approve this purchase', default: false } }, required: ['approve'] },
  }, { timeout: ANSWER_MS }).catch(() => null).finally(() => asking.delete(q.id)));
  return asking.get(q.id)!;
}

server.registerTool('stores', {
  description: 'The stores that this server has learned, and what it can buy at each.',
  inputSchema: {},
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async () => text([...stores()].map(([name, r]) => `${name}: ${r.store.item}, at ${urlOf(r)}`).join('\n') || 'None yet. Run npm run learn first.'));

server.registerTool('quote', {
  description: 'Fill a basket at the store and read the real total, with shipping and fees. Buys nothing. Returns a quote id for buy.',
  inputSchema: { store: z.string().describe('A name from the stores tool'), item: z.string().min(1).describe('Exact product name'), quantity: z.number().int().min(1).max(20), subscription: z.boolean().describe('True only if the person asked for repeated deliveries') },
  annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true },
}, async ({ store, item, quantity, subscription }) => {
  const recipe = stores().get(store);
  if (!recipe) return text(`No quote. There is no learned store called ${store}. Known: ${[...stores().keys()].join(', ')}.`, true);
  const id = randomUUID();
  const approval: Approval = { item, quantity, recurring: subscription, maxTotalCents: Number.MAX_SAFE_INTEGER, shipTo: shipTo(profile) };
  const found = await withBrowser((b) => quote(b, { id, storeUrl: urlOf(recipe), approval, profile, recipe, journalDir: HOME }));
  if ('problems' in found) return text(`No quote. ${found.problems.join(' ')}`, true);
  const q: Quote = { id, store, quotedAt: Date.now(), approval: { ...approval, maxTotalCents: found.totalCents } };
  save(q);
  return text(`Quote id: ${id}\n${basket(q.approval)}\n\nNothing was bought. The quote is good for ${VALID_MS / 60_000} minutes.`);
});

server.registerTool('buy', {
  description: 'Buy what was quoted. The person is shown the quoted basket and total and has to say yes. If the store then asks for more, nothing is bought. Calling this again with the same quote never pays twice.',
  inputSchema: { quote_id: z.uuid() },
  annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
}, async ({ quote_id }) => {
  let q = load(quote_id);
  if (!q) return NO_QUOTE;
  const recipe = stores().get(q.store);
  if (!recipe) return text(`The saved steps for ${q.store} are gone, so nothing was done.`, true);
  // Once a payment has left, this can only find out what became of it, and that is never too late.
  const last = lastPayment(q.id);
  if (!last || last.outcome === 'not_ordered') {
    if (q.answer === 'no') return text('Nothing was bought. The person said no to this quote.', true);
    if (Date.now() - q.quotedAt > VALID_MS) return text('Nothing was bought. This quote is too old. Get a new one.', true);
    if (!q.answer) {
      if (!server.server.getClientCapabilities()?.elicitation) return text('Nothing was bought. This client cannot ask the person for approval, and a model cannot approve a purchase for them.', true);
      const reply = await ask(q, urlOf(recipe));
      if (!reply) return text('Nothing was bought. The person did not answer.', true);
      const yes = reply.action === 'accept' && reply.content?.approve === true;
      save((q = { ...q, answer: yes ? 'yes' : 'no' }));
      if (q.answer === 'no') return text('Nothing was bought. The person did not approve it.');
      if (Date.now() - q.quotedAt > VALID_MS) return text('Nothing was bought. The yes came after the quote had run out. Get a new one.', true);
    }
  }
  const { id, approval } = q;
  try {
    const { status, message, path } = await withBrowser((b) => buyOnce(b, { id, storeUrl: urlOf(recipe), approval, profile, recipe, journalDir: HOME, model: MODELS.shopper }));
    return text(`Status: ${status}\nQuote id: ${id}\nHow: ${path}\n\n${message}`, status !== 'bought');
  } catch (e) {
    return text(`The purchase stopped: ${(e as Error).message}\nCall order_status with quote id ${id} before anything else.`, true);
  }
});

server.registerTool('order_status', {
  description: 'What became of a quote: not approved, not paid, paid with the result unknown, or ordered. Reads the record on disk. Opens no store and pays nothing.',
  inputSchema: { quote_id: z.uuid() },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async ({ quote_id }) => {
  const q = load(quote_id);
  if (!q) return NO_QUOTE;
  const last = lastPayment(q.id);
  if (last?.outcome === 'ordered') return text(`Ordered. Order ${last.orderId}.\n${basket(q.approval)}`);
  if (last?.outcome === null) return text(`A payment of ${usd(last.totalCents!)} left at ${last.sentAt} and its result is not known. Do not get a new quote for this. Call buy with the same quote id: it looks for the order at the store and does not pay again.`);
  if (last) return text('Not ordered. The store refused the payment.');
  if (q.answer === 'yes') return text('Approved, and no payment has left. The purchase may still be running.');
  return text(q.answer === 'no' ? 'Not bought. The person said no.' : 'Not bought. The person has not approved it.');
});

await server.connect(new StdioServerTransport());
