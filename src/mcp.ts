import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { chromium, type Browser } from 'playwright';
import { z } from 'zod';
import { buyOnce, quote } from './buy.ts';
import { readJournal, type Approval } from './gate.ts';
import type { Profile, Recipe } from './recipe.ts';

const STORE_URL = process.env.STORE_URL ?? 'http://127.0.0.1:4100';
const HOME = process.env.BUY_ONCE_HOME ?? `${homedir()}/.buy-once`;
/** How long a quote, and a yes to it, can start a payment. */
const VALID_MS = 15 * 60_000;
/** People take longer to answer than programs do. */
const ANSWER_MS = 10 * 60_000;
const recipe = JSON.parse(readFileSync(new URL('../recipes/northfold.json', import.meta.url), 'utf8')) as Recipe;
const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const shipTo = `${profile.name}, ${profile.address}, ${profile.city}, ${profile.state} ${profile.zip}`;

/** One quote is one purchase, with one journal. That is why buying the same quote again cannot pay again. */
type Quote = { id: string; quotedAt: number; approval: Approval; answer?: 'yes' | 'no' };
const file = (id: string) => `${HOME}/${id}.json`;
const journal = (id: string) => readJournal(`${HOME}/${id}.jsonl`);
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
  instructions: 'Buys from a store whose checkout was learned before. Call quote, then buy with the quote id. The person approves the real basket and total in their own client; you cannot approve for them. If you lose the answer to buy, call order_status. Never get a new quote to retry a purchase whose result you do not know: a new quote is a new purchase.',
});

type Reply = Awaited<ReturnType<typeof server.server.elicitInput>> | null;
const asking = new Map<string, Promise<Reply>>();
/** One question per quote, even if the agent calls buy several times at once. */
function ask(q: Quote) {
  if (!asking.has(q.id)) asking.set(q.id, server.server.elicitInput({
    message: `Buy this from ${STORE_URL}?\n${basket(q.approval)}`,
    requestedSchema: { type: 'object', properties: { approve: { type: 'boolean', title: 'Approve this purchase', default: false } }, required: ['approve'] },
  }, { timeout: ANSWER_MS }).catch(() => null).finally(() => asking.delete(q.id)));
  return asking.get(q.id)!;
}

server.registerTool('quote', {
  description: 'Fill a basket at the store and read the real total, with shipping and fees. Buys nothing. Returns a quote id for buy.',
  inputSchema: { item: z.string().min(1).describe('Exact product name'), quantity: z.number().int().min(1).max(20), subscription: z.boolean().describe('True only if the person asked for repeated deliveries') },
  annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true },
}, async ({ item, quantity, subscription }) => {
  const id = randomUUID();
  const approval: Approval = { item, quantity, recurring: subscription, maxTotalCents: Number.MAX_SAFE_INTEGER, shipTo };
  const found = await withBrowser((b) => quote(b, { id, storeUrl: STORE_URL, approval, profile, recipe, journalDir: HOME }));
  if ('problems' in found) return text(`No quote. ${found.problems.join(' ')}`, true);
  const q: Quote = { id, quotedAt: Date.now(), approval: { ...approval, maxTotalCents: found.totalCents } };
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
  // Once a payment has left, this can only find out what became of it, and that is never too late.
  const last = journal(q.id).at(-1)?.event;
  if (last !== 'payment_sent' && last !== 'ordered') {
    if (q.answer === 'no') return text('Nothing was bought. The person said no to this quote.', true);
    if (Date.now() - q.quotedAt > VALID_MS) return text('Nothing was bought. This quote is too old. Get a new one.', true);
    if (!q.answer) {
      if (!server.server.getClientCapabilities()?.elicitation) return text('Nothing was bought. This client cannot ask the person for approval, and a model cannot approve a purchase for them.', true);
      const reply = await ask(q);
      if (!reply) return text('Nothing was bought. The person did not answer.', true);
      const yes = reply.action === 'accept' && reply.content?.approve === true;
      save((q = { ...q, answer: yes ? 'yes' : 'no' }));
      if (q.answer === 'no') return text('Nothing was bought. The person did not approve it.');
      if (Date.now() - q.quotedAt > VALID_MS) return text('Nothing was bought. The yes came after the quote had run out. Get a new one.', true);
    }
  }
  const { id, approval } = q;
  try {
    const { status, message, path } = await withBrowser((b) => buyOnce(b, { id, storeUrl: STORE_URL, approval, profile, recipe, journalDir: HOME, model: process.env.MODEL ?? 'claude-sonnet-5-6' }));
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
  const last = journal(q.id).at(-1);
  if (last?.event === 'ordered') return text(`Ordered. Order ${last.orderId}.\n${basket(q.approval)}`);
  if (last?.event === 'payment_sent') return text(`A payment of ${usd(last.totalCents!)} left at ${last.at} and its result is not known. Do not get a new quote for this. Call buy with the same quote id: it looks for the order at the store and does not pay again.`);
  if (last) return text('Not ordered. The store refused the payment.');
  if (q.answer === 'yes') return text('Approved, and no payment has left. The purchase may still be running.');
  return text(q.answer === 'no' ? 'Not bought. The person said no.' : 'Not bought. The person has not approved it.');
});

await server.connect(new StdioServerTransport());
