import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Page } from 'playwright';
import { CARD } from './card.ts';
import { pageText } from './page.ts';
import { readCheckout, readOrders, readOutcome, type Checkout } from './questions.ts';

/** What the buyer agreed to. */
export type Approval = { item: string; quantity: number; recurring: boolean; maxTotalCents: number };

type Entry = { at: string; event: 'payment_sent' | 'ordered' | 'not_ordered'; orderId?: string | null };

export const toCents = (text: string | null) => {
  const m = text?.replace(/,/g, '').match(/(\d+)(?:\.(\d{2}))?/);
  return m ? Number(m[1]) * 100 + Number(m[2] ?? 0) : null;
};

/** The model only reads the page. This decides. */
export function compare(seen: Checkout, approval: Approval, text: string): string[] {
  const { item, quantity, recurring, maxTotalCents } = approval;
  const problems: string[] = [];
  const [first, ...others] = seen.items;
  if (!first || others.length || first.name.trim().toLowerCase() !== item.toLowerCase()) problems.push(`Approved item: ${item}. On the page: ${seen.items.map((i) => i.name).join(', ') || 'nothing'}.`);
  else if (first.quantity !== quantity) problems.push(`Approved quantity: ${quantity}. On the page: ${first.quantity}.`);
  if (seen.recurring && !recurring) problems.push('Approved as a one-time purchase, but the page starts a repeated charge.');
  if (!seen.recurring && recurring) problems.push('Approved as a repeated purchase, but the page is for one time only.');
  // The model may misread a number, so the amount it reports must be on the page.
  const cents = toCents(seen.total);
  if (cents === null || !seen.total || !text.includes(seen.total)) problems.push('The total could not be read.');
  else if (cents > maxTotalCents) problems.push(`Approved up to $${(maxTotalCents / 100).toFixed(2)}. The total is $${(cents / 100).toFixed(2)}.`);
  return problems;
}

/**
 * Stands between the browser and the money. Whoever drives the browser, saved script or model:
 *  - the card is filled only if the page matches the approval
 *  - only one payment request leaves the browser until its outcome is known
 *  - the attempt is on disk before the request leaves, so a restart knows about it
 */
export class Gate {
  #approved: string | null = null;
  #page: Page;
  #status = 0;
  readonly approval: Approval;
  readonly journal: string;

  private constructor(page: Page, approval: Approval, journal: string) { this.#page = page; this.approval = approval; this.journal = journal; }

  static async open(page: Page, approval: Approval, journal: string) {
    const gate = new Gate(page, approval, journal);
    mkdirSync(dirname(journal), { recursive: true });
    page.on('response', (r) => { if (r.request().isNavigationRequest()) gate.#status = r.status(); });
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (request.method() === 'GET' || !(request.postData() ?? '').includes(CARD['#card'])) return route.continue();
      if (gate.pending() || gate.#approved === null) return route.abort('blockedbyclient');
      gate.#approved = null;
      gate.#status = 0;
      if (!gate.#claim()) return route.abort('blockedbyclient');
      gate.#write({ event: 'payment_sent' });
      return route.continue();
    });
    return gate;
  }

  #write(e: Omit<Entry, 'at'>) { appendFileSync(this.journal, JSON.stringify({ at: new Date().toISOString(), ...e }) + '\n', { flush: true }); }

  #entries(): Entry[] {
    return existsSync(this.journal) ? readFileSync(this.journal, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Entry) : [];
  }

  /** Two workers may hold the same purchase. Creating this file succeeds for only one of them. */
  #claim() {
    const attempt = this.#entries().filter((e) => e.event === 'payment_sent').length + 1;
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
  async beforeClick() { if (this.#approved !== null && (await pageText(this.#page)) !== this.#approved) this.#approved = null; }

  /** Reasons not to pay on this page. An empty list means the card may be filled. */
  async check(known?: { pageText: string; read: Checkout }): Promise<string[]> {
    if (this.ordered()) return ['This purchase is already complete.'];
    if (this.pending()) return ['A payment was already sent and its outcome is not known. Do not pay again. Find out whether the order exists.'];
    const text = await pageText(this.#page);
    // A page that is word for word the one seen while learning does not need reading again. The approval is still compared.
    const seen = text === known?.pageText ? known.read : await readCheckout(text);
    const problems = compare(seen, this.approval, text);
    if (problems.length) return problems;
    this.#approved = text;
    return [];
  }

  /** Call after submitting. Settles the attempt only if the page is clear about it. */
  async outcome(): Promise<'ordered' | 'not_ordered' | 'unclear' | 'not_sent'> {
    if (!this.pending()) return this.ordered() ? 'ordered' : 'not_sent';
    // A server error, or no answer at all, says nothing about the order, whatever the page claims.
    if (this.#status === 0 || this.#status >= 500) return 'unclear';
    const text = await pageText(this.#page);
    const { outcome, orderId } = await readOutcome(text);
    if (outcome === 'ordered' && orderId && text.includes(orderId)) { this.settle('ordered', orderId); return 'ordered'; }
    if (outcome === 'not_ordered') { this.settle('not_ordered'); return 'not_ordered'; }
    return 'unclear';
  }

  /** Is the lost payment's order on any of these pages? An older order for the same thing does not count. */
  async findOrder(pages: string[]): Promise<string | null> {
    const sent = this.#last();
    if (sent?.event !== 'payment_sent') return null;
    const since = Date.parse(sent.at) - 2 * 60_000; // Stores often show minutes only, and clocks differ.
    for (const page of pages) for (const o of (await readOrders(page)).orders) {
      if (page.includes(o.id) && o.placed && Date.parse(o.placed) >= since) { this.settle('ordered', o.id); return o.id; }
    }
    return null;
  }
}
