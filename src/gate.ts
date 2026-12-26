import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Page } from 'playwright';
import { CARD } from './card.ts';
import { pageText } from './page.ts';
import { readCheckout, readOrders, readOutcome, type Checkout } from './questions.ts';

/** What the buyer agreed to. */
export type Approval = { item: string; quantity: number; recurring: boolean; maxTotalCents: number; shipTo: string };

type Entry = { at: string; event: 'payment_sent' | 'ordered' | 'not_ordered'; orderId?: string | null; totalCents?: number };

/** US dollars written in full, such as $1,054.50. Anything else is refused, not guessed. */
export const toCents = (text: string | null) => (text && /^\$(\d{1,3}(,\d{3})+|\d+)\.\d{2}$/.test(text.trim()) ? Number(text.replace(/\D/g, '')) : null);

/** The amount has to be the one on the page's total line. A subtotal does not count. */
const isTotal = (amount: string, text: string) => text.split('\n').some((l) => /^(order |grand )?total\b/i.test(l.trim()) && l.trim().endsWith(` ${amount.trim()}`));

const cardIn = (text: string) => {
  try { return decodeURIComponent(text.replace(/\+/g, ' ')).replace(/\D/g, '').includes(CARD['#card']); } catch { return text.replace(/\D/g, '').includes(CARD['#card']); }
};

/** The model only reads the page. This decides. */
export function compare(seen: Checkout, approval: Approval, text: string): string[] {
  const { item, quantity, recurring, maxTotalCents, shipTo } = approval;
  const problems: string[] = [];
  const [first, ...others] = seen.items;
  if (!first || others.length || first.name.trim().toLowerCase() !== item.toLowerCase()) problems.push(`Approved item: ${item}. On the page: ${seen.items.map((i) => i.name).join(', ') || 'nothing'}.`);
  else if (first.quantity !== quantity) problems.push(`Approved quantity: ${quantity}. On the page: ${first.quantity}.`);
  if (seen.recurring && !recurring) problems.push('Approved as a one-time purchase, but the page starts a repeated charge.');
  if (!seen.recurring && recurring) problems.push('Approved as a repeated purchase, but the page is for one time only.');
  if (!text.includes(shipTo)) problems.push(`Approved delivery to ${shipTo}. The page does not show that address.`);
  // The model may misread a number, so code looks for the amount it reports.
  const cents = toCents(seen.total);
  if (cents === null || !seen.total || !isTotal(seen.total, text)) problems.push('The total could not be read.');
  else if (cents > maxTotalCents) problems.push(`Approved up to $${(maxTotalCents / 100).toFixed(2)}. The total is $${(cents / 100).toFixed(2)}.`);
  return problems;
}

/**
 * Stands between the browser and the money. Whoever drives the browser, saved script or model:
 *  - the card is filled only if the page matches the approval
 *  - the learned payment address accepts one request per check, and nothing else may carry the card
 *  - after a payment has left, no other leaves until its outcome is known
 *  - the attempt is on disk before the request leaves, so a restart knows about it
 */
export class Gate {
  /** The page that passed the check, and which payment attempt it was checked for. */
  #approved: { text: string; attempt: number; totalCents: number } | null = null;
  #sent = false;
  #page: Page;
  #status = 0;
  readonly approval: Approval;
  readonly journal: string;
  /** Why the last check said no. */
  problems: string[] = [];

  private constructor(page: Page, approval: Approval, journal: string) { this.#page = page; this.approval = approval; this.journal = journal; }

  static async open(page: Page, approval: Approval, journal: string, paymentPath: string) {
    const gate = new Gate(page, approval, journal);
    mkdirSync(dirname(journal), { recursive: true });
    page.on('response', (r) => { if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) gate.#status = r.status(); });
    await page.context().route('**/*', async (route) => {
      const request = route.request();
      const pays = request.method() !== 'GET' && new URL(request.url()).pathname === paymentPath;
      if (!pays) return cardIn(request.url()) || cardIn(request.postData() ?? '') ? route.abort('blockedbyclient') : route.continue();
      const approved = gate.#approved;
      gate.#approved = null;
      if (!approved || gate.pending() || gate.ordered() || !gate.#claim(approved.attempt)) return route.abort('blockedbyclient');
      gate.#status = 0;
      gate.#sent = true;
      gate.#write({ event: 'payment_sent', totalCents: approved.totalCents });
      return route.continue();
    });
    return gate;
  }

  #write(e: Omit<Entry, 'at'>) { appendFileSync(this.journal, JSON.stringify({ at: new Date().toISOString(), ...e }) + '\n', { flush: true }); }

  #entries(): Entry[] {
    return existsSync(this.journal) ? readFileSync(this.journal, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Entry) : [];
  }

  #attempts() { return this.#entries().filter((e) => e.event === 'payment_sent').length; }

  /** Creating this file succeeds once per attempt, so a check made before another payment is worth nothing after it. */
  #claim(attempt: number) {
    try { closeSync(openSync(`${this.journal}.payment-${attempt}`, 'wx')); return true; } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    }
  }

  sentAt() { return this.#entries().findLast((e) => e.event === 'payment_sent')?.at ?? null; }

  #last() { return this.#entries().at(-1); }

  /** A payment left the browser and nobody knows yet what became of it. */
  pending() { return this.#last()?.event === 'payment_sent'; }
  ordered() { const e = this.#last(); return e?.event === 'ordered' ? { orderId: e.orderId ?? null } : null; }
  settle(event: 'ordered' | 'not_ordered', orderId: string | null = null) { this.#write({ event, orderId }); }

  /** The approval was for the page as it was. If the page has changed since, it no longer counts. */
  async beforeClick() { if (this.#approved !== null && (await pageText(this.#page)) !== this.#approved.text) this.#approved = null; }

  /** Reasons not to pay on this page. An empty list means the card may be filled. */
  async check(known?: { pageText: string; read: Checkout }): Promise<string[]> {
    return (this.problems = await this.#check(known));
  }

  async #check(known?: { pageText: string; read: Checkout }): Promise<string[]> {
    this.#approved = null;
    const attempt = this.#attempts() + 1;
    if (this.ordered()) return ['This purchase is already complete.'];
    if (this.pending()) return ['A payment was already sent and its outcome is not known. Do not pay again. Find out whether the order exists.'];
    const text = await pageText(this.#page);
    // A page that is word for word the one seen while learning does not need reading again. The approval is still compared.
    const seen = text === known?.pageText ? known.read : await readCheckout(text);
    const problems = compare(seen, this.approval, text);
    if (problems.length) return problems;
    this.#approved = { text, attempt, totalCents: toCents(seen.total)! };
    return [];
  }

  /** Call after submitting. Settles the attempt only if the page is clear about it. */
  async outcome(): Promise<'ordered' | 'not_ordered' | 'unclear' | 'not_sent'> {
    if (!this.pending()) return this.ordered() ? 'ordered' : 'not_sent';
    // This page says nothing about a payment that another worker sent.
    if (!this.#sent) return 'unclear';
    // A server error, or no answer at all, says nothing about the order, whatever the page claims.
    if (this.#status === 0 || this.#status >= 500) return 'unclear';
    const text = await pageText(this.#page);
    const { outcome, orderId } = await readOutcome(text);
    if (outcome === 'ordered' && orderId && text.includes(orderId)) { this.settle('ordered', orderId); return 'ordered'; }
    if (outcome === 'not_ordered') { this.settle('not_ordered'); return 'not_ordered'; }
    return 'unclear';
  }

  #ordersOfOtherPurchases() {
    const dir = dirname(this.journal);
    return new Set(readdirSync(dir).filter((f) => f.endsWith('.jsonl') && f !== basename(this.journal)).flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/"orderId":"([^"]+)"/g)].map((m) => m[1])));
  }

  /**
   * Is the lost payment's order on any of these pages? It has to be for the same thing and the same total, placed since
   * the payment left, and not belong to another purchase. If two orders fit, nobody can tell which it is.
   */
  async findOrder(pages: string[]): Promise<string | null> {
    const sent = this.#last();
    if (sent?.event !== 'payment_sent') return null;
    const since = Date.parse(sent.at) - 2 * 60_000; // Stores often show minutes only, and clocks differ.
    const taken = this.#ordersOfOtherPurchases();
    const found = new Set<string>();
    for (const page of pages) for (const o of (await readOrders(page)).orders) {
      const placed = o.placed ? Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(o.placed) ? o.placed : `${o.placed}Z`) : NaN;
      if (page.includes(o.id) && !taken.has(o.id) && placed >= since && o.item.trim().toLowerCase() === this.approval.item.toLowerCase() && o.quantity === this.approval.quantity && toCents(o.total) === sent.totalCents) found.add(o.id);
    }
    if (found.size !== 1) return null;
    const [id] = found;
    this.settle('ordered', id);
    return id!;
  }
}
