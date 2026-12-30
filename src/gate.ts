import type { Page, Request, Route } from 'playwright';
import { cardFields, carriesCard } from './card.ts';
import type { Journal } from './journal.ts';
import { pageText } from './page.ts';
import { readCheckout, readOrders, readOutcome, type Checkout } from './questions.ts';
import { addressOf, sameAddress, STATES, tokensIn, type Payment } from './recipe.ts';

/** What the buyer agreed to. */
export type Approval = { item: string; quantity: number; recurring: boolean; maxTotalCents: number; shipTo: string };

const AMOUNT = /(?:US ?\$|USD ?\$?|\$) ?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}(?![\d.,]*\d)|(?<![\d.,])(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2} ?USD\b/g;

/** US dollars written in full, such as $1,054.50 or 54.00 USD. Anything else is refused, not guessed. */
export const toCents = (text: string | null) => (text?.trim().match(AMOUNT)?.[0] === text?.trim() && text ? Number(text.replace(/\D/g, '')) : null);

const TOTAL = /\b(total|amount due|due (today|now)|balance due|(you|to|you'll|you will) pay|amount to pay)\b|^(pay|place order)\b/i;
const NOT_THE_TOTAL = /\bsub-?total|\b(items?|product|merchandise|shipping|tax|savings?|discounts?|before|estimated tax|orders?) total|\btotal (savings?|discounts?|tax|items|before)|saved?\b/i;

/** Every amount that the page calls the total. The words can be on the same line or, in many layouts, on the line above. */
export function totals(text: string): number[] {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.flatMap((line, i) => {
    const amounts = line.match(AMOUNT);
    if (!amounts) return [];
    const words = line.replace(AMOUNT, '').replace(/[^a-z]/gi, '').length > 3 ? line : `${lines[i - 1] ?? ''} ${line}`;
    if (!TOTAL.test(words) || (NOT_THE_TOTAL.test(words) && !/\border total\b/i.test(words))) return [];
    return [toCents(amounts.at(-1)!)!];
  });
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const WINDOW = 320;
/** Is the whole address in one place on the page? Stores break it over lines, write the state in full, or show it in form fields. */
export function showsAddress(text: string, shipTo: string) {
  const page = ` ${words(text)} `;
  const parts = words(shipTo).split(' ');
  const has = (area: string, w: string) => area.includes(` ${w} `) || (STATES[w.toUpperCase()] !== undefined && area.includes(` ${words(STATES[w.toUpperCase()]!)} `));
  for (let at = page.indexOf(` ${parts[0]} `); at >= 0; at = page.indexOf(` ${parts[0]} `, at + 1)) if (parts.every((w) => has(page.slice(at, at + WINDOW), w))) return true;
  return false;
}

/** What must not change between the check and the payment, on a page where other things, such as a countdown, may. */
const terms = (text: string) => JSON.stringify([text.match(AMOUNT) ?? [], text.split('\n').filter((l) => /: (not )?ticked$/.test(l))]);

/**
 * A menu can look like a product name. It is one if the page has these words, but never with a price or a quantity near
 * them. If the page does not have the words, the model put them in its own, and then they count as the basket.
 */
const isMenu = (name: string, text: string) => {
  const lines = text.split('\n');
  const at = lines.flatMap((l, i) => (l.toLowerCase().includes(name.trim().toLowerCase()) ? [i] : []));
  return at.length > 0 && !at.some((i) => /\d\.\d{2}\b|\b\d+ ?[x×]|[x×] ?\d+\b|\b(qty|quantity)\b/i.test(lines.slice(Math.max(0, i - 1), i + 4).join('\n')));
};

const REPEATS = /\b(every|each) (other )?(\d+ ?|two |three |six )?(day|week|month|quarter|year)s?\b|\b(weekly|fortnightly|monthly|quarterly|yearly|annually)\b|\bper (week|month|year)\b|\/ ?(wk|week|mo|mth|month|yr|year)\b|\bsubscription\b|\bauto-?(matic(ally)?)?[ -]?(renew|ship|deliver)\w*|\brenews?\b|\brecurring\b/i;
/** One payment in parts is not a repeated purchase. */
const IN_PARTS = /\b\d+ (\S+ )?(payments|instal+ments)\b|\bpay in \d/i;

/**
 * The words with which the basket itself says that it will be delivered or charged again. Models miss these when a box
 * for the same thing stands next to them and is not ticked, so code looks. An offer that was not taken does not count.
 */
export function saysRepeats(text: string, item: string): string | null {
  const [shown = '', form = ''] = text.split('\n\nForm:\n');
  const notTaken = form.split('\n').flatMap((l) => l.match(/^(.+): not ticked$/)?.[1]?.toLowerCase() ?? []);
  const lines = shown.split('\n');
  const about = lines.flatMap((line, i) => {
    if (!line.toLowerCase().includes(item.toLowerCase())) return TOTAL.test(line) && line.match(AMOUNT) ? [line] : [];
    // The item, and what follows it down to its price.
    const rest = lines.slice(i, i + 4);
    const price = rest.findIndex((l) => l.match(AMOUNT));
    return rest.slice(0, price < 0 ? 1 : price + 2);
  });
  return about.find((l) => REPEATS.test(l) && !IN_PARTS.test(l) && !notTaken.some((o) => o.includes(l.toLowerCase()) || l.toLowerCase().includes(o))) ?? null;
}

export type Seen = { text: string; read: Checkout };
/** `missing`: the page does not say. That is no reason to keep the card back, but it is a reason not to pay. */
export type Problem = { missing: boolean; message: string };

/**
 * The model only reads pages. This decides. Many stores show the basket, the address and the total on different pages, so
 * what the page in front does not say is looked up on the earlier ones, latest first. The total has to be on this page.
 */
export function compare({ text, read }: Seen, approval: Approval, earlier: Seen[] = []): Problem[] {
  const { item, quantity, recurring, maxTotalCents, shipTo } = approval;
  const problems: Problem[] = [];
  const no = (message: string, missing = false) => problems.push({ missing, message });

  const source = [{ text, read }, ...earlier].find((p) => p.read.items.some((i) => !isMenu(i.name, p.text)));
  const basket = source?.read;
  if (!basket) no(`Approved item: ${item}. No page showed what is in the basket.`, true);
  else {
    const [first, ...others] = basket.items;
    if (others.length || first!.name.trim().toLowerCase() !== item.toLowerCase()) no(`Approved item: ${item}. In the basket: ${basket.items.map((i) => i.name).join(', ')}.`);
    else if (first!.quantity !== quantity) no(`Approved quantity: ${quantity}. In the basket: ${first!.quantity}.`);
    const says = saysRepeats(text, item) ?? saysRepeats(source!.text, item);
    const repeats = basket.recurring || read.recurring || says !== null;
    if (repeats && !recurring) no(`Approved as a one-time purchase, but this starts a repeated charge${says ? `: "${says.trim().slice(0, 120)}"` : ''}.`);
    if (!repeats && recurring) no('Approved as a repeated purchase, but this is for one time only.');
  }

  // An address with a different number in it is a different address. One without any, such as "Austin, TX", says too little.
  const street = shipTo.slice(shipTo.indexOf(',') + 1); // Some review pages leave out the name. Another page has to show it.
  const elsewhere = read.shipTo !== null && /\d/.test(read.shipTo) && !showsAddress(read.shipTo, street) && !showsAddress(text, street);
  if (elsewhere) no(`Approved delivery to ${shipTo}. The page says ${read.shipTo}.`);
  else if (![text, ...earlier.map((p) => p.text)].some((t) => showsAddress(t, shipTo))) no(`Approved delivery to ${shipTo}. No page showed that address.`, true);

  // The model may misread a number, so code looks for the amount it reports. If the page shows two totals, the higher one has to be it.
  const cents = toCents(read.total);
  const shown = totals(text);
  if (cents !== null && cents === Math.max(...shown)) { if (cents > maxTotalCents) no(`Approved up to $${(maxTotalCents / 100).toFixed(2)}. The total is $${(cents / 100).toFixed(2)}.`); }
  else no('The total could not be read.', shown.every((c) => c <= maxTotalCents));
  return problems;
}

/**
 * Stands between the browser and the money. Whoever drives the browser, saved script or model:
 *  - the card is filled only if nothing on the page contradicts the approval
 *  - the order leaves only if item, quantity, terms, address and total were all seen and all match, at the moment of the click
 *  - the learned order address accepts one request per check, and the card, or a token that stands for it, may go nowhere else
 *  - after a payment has left, no other leaves until its outcome is known
 *  - the attempt is on disk before the request leaves, so a restart knows about it
 * The browser has to come from openSession, or a payment held here leaves when the worker is killed.
 */
export class Gate {
  /** Set by a click that may pay: which payment attempt was checked, and for how much. */
  #approved: { attempt: number; totalCents: number } | null = null;
  /** This worker sent a payment, or something that may have been one. */
  #sent = false;
  /** The approved click sent something to an address nobody has seen before, and no known order request yet. It may be the order. */
  #maybe = false;
  #blocked = false;
  /** The last click might have paid, and was not approved. */
  #refused = false;
  #page: Page;
  /** The requests that may have paid, and how the store answered each. 0 is no answer. Other pages that load meanwhile prove nothing. */
  #answers = new Map<Request, number>();
  #payment: Payment;
  /** Stand-ins for the card, handed out by the store's payment company. */
  #tokens = new Set<string>();
  /** One text per page seen on the way, latest first. */
  #trail: string[] = [];
  #reads = new Map<string, Promise<Checkout>>();
  #secondReads = new Map<string, Promise<Checkout>>();
  /** A page allowed the card to be filled, so it may go to the payment company. */
  #cardAllowed = false;
  readonly approval: Approval;
  readonly journal: Journal;
  /** Why the last check said no. */
  problems: string[] = [];
  /** The last thing that spoke against buying, until a check finds nothing wrong. A later page that says too little does not replace it. */
  against: string[] = [];

  private constructor(page: Page, approval: Approval, journal: Journal, payment: Payment, known: Seen[]) { for (const k of known) for (const reads of [this.#reads, this.#secondReads]) reads.set(k.text, Promise.resolve(k.read)); this.#payment = payment; this.#page = page; this.approval = approval; this.journal = journal; }

  static async open(page: Page, approval: Approval, journal: Journal, payment: Payment, known: Seen[] = []) {
    const gate = new Gate(page, approval, journal, payment, known);
    page.on('response', (r) => {
      let first = r.request();
      for (let from = first.redirectedFrom(); from; from = from.redirectedFrom()) first = from;
      // A redirect is not an answer yet. The page that it leads to is.
      if (gate.#answers.has(first) && (r.status() < 300 || r.status() >= 400)) gate.#answers.set(first, r.status());
    });
    await page.context().route('**/*', (route) => gate.#guard(route));
    return gate;
  }

  #secret(r: Request) {
    const sent = `${r.url()}\n${r.postData() ?? ''}`;
    return carriesCard(sent) || [...this.#tokens].some((t) => sent.includes(t));
  }

  #isOrder(r: Request) {
    const { order } = this.#payment;
    return r.method() !== 'GET' && sameAddress(addressOf(r.url()), order) && (!order.shared || this.#secret(r));
  }

  async #guard(route: Route) {
    const request = route.request();
    if (this.#isOrder(request)) {
      const approved = this.#approved;
      this.#approved = null;
      if (!approved || !this.#leave(approved)) { this.#blocked = true; return route.abort('blockedbyclient'); }
      this.#maybe = false;
      this.#answers = new Map([[request, 0]]);
      return route.continue();
    }
    if (!this.#secret(request)) {
      // If the store has changed where it sends orders, this could be one. After an approved click it may go, but it counts
      // as a payment until the store has answered. After any other click it may not go.
      const { card, other } = this.#payment;
      const unknown = request.method() !== 'GET' && request.resourceType() !== 'ping' && ![...card, ...other].some((a) => sameAddress(a, addressOf(request.url())));
      if (!unknown || !(this.#refused || this.#approved)) return route.continue();
      if (!this.#approved || !this.#leave(this.#approved)) { this.#blocked = true; return route.abort('blockedbyclient'); }
      this.#maybe = true;
      this.#answers.set(request, 0);
      return route.continue();
    }
    // The card on its way to the payment company. No money moves yet.
    if (!this.#cardAllowed || request.method() === 'GET' || !this.#payment.card.some((a) => sameAddress(a, addressOf(request.url())))) return route.abort('blockedbyclient');
    if (request.isNavigationRequest()) return route.continue();
    const response = await route.fetch().catch(() => null);
    if (!response) return route.abort();
    // Known before the page has it, so the page cannot send it anywhere first.
    for (const t of tokensIn(await response.text())) this.#tokens.add(t);
    return route.fulfill({ response });
  }

  /** Put the payment on disk before it goes. False if it may not go. */
  #leave(approved: { attempt: number; totalCents: number }) {
    if (this.#maybe) return true; // Same click, already on disk.
    if (!this.journal.send(approved.attempt, approved.totalCents)) return false;
    this.#sent = true;
    this.#answers.clear();
    return true;
  }

  sentAt() { return this.journal.last()?.sentAt ?? null; }

  /** Was an order stopped since the last click? */
  blocked() { return this.#blocked; }
  /** A payment left the browser and nobody knows yet what became of it. */
  pending() { return this.journal.last()?.outcome === null; }
  ordered() { const p = this.journal.last(); return p?.outcome === 'ordered' ? { orderId: p.orderId } : null; }
  settle(event: 'ordered' | 'not_ordered', orderId: string | null = null) { this.#approved = null; this.#maybe = false; this.journal.settle(event, orderId); }

  /** A page that is word for word one from the learning run does not need reading again. The approval is still compared. */
  #read(text: string, again = false): Promise<Seen> {
    const reads = again ? this.#secondReads : this.#reads;
    if (!reads.has(text)) reads.set(text, readCheckout(text, again));
    return reads.get(text)!.then((read) => ({ text, read }), (e) => { reads.delete(text); throw e; });
  }

  /** Earlier pages, latest first, up to the sixth that nobody has read yet. A checkout on one page can pass through a dozen states. None is left out in between, because it might show another basket. */
  #lookBack(text: string, again: boolean) {
    const earlier = this.#trail.filter((t) => t !== text);
    let unread = 0;
    const end = earlier.findIndex((t) => !(again ? this.#secondReads : this.#reads).has(t) && ++unread > 5);
    return end < 0 ? earlier : earlier.slice(0, end);
  }

  /** What speaks against buying what this page shows. `paying`: money may move next, so two models have to agree that nothing does. */
  async #problems(text: string, paying = false): Promise<Problem[]> {
    if (this.ordered()) return [{ missing: false, message: 'This purchase is already complete.' }];
    if (this.pending()) return [{ missing: false, message: 'A payment was already sent and its outcome is not known. Do not pay again. Find out whether the order exists.' }];
    try {
      const judge = async (again: boolean) => {
        const now = await this.#read(text, again);
        const problems = compare(now, this.approval);
        return problems.some((p) => p.missing) ? compare(now, this.approval, await Promise.all(this.#lookBack(text, again).map((t) => this.#read(t, again)))) : problems;
      };
      const problems = await judge(false);
      return problems.length || !paying ? problems : await judge(true);
    } catch (e) {
      // No reader, no payment.
      return [{ missing: false, message: `The page could not be read: ${(e as Error).message.slice(0, 200)}` }];
    }
  }

  /** What this page asks for the approved basket, read and checked as before a payment. Allows nothing: the card stays out. */
  async price(): Promise<{ totalCents: number } | { problems: string[] }> {
    const text = await pageText(this.#page);
    const problems = await this.#problems(text, true);
    if (problems.length) return { problems: problems.map((p) => p.message) };
    return { totalCents: toCents((await this.#read(text)).read.total)! };
  }

  #note(problems: Problem[]) {
    const against = problems.filter((p) => !p.missing).map((p) => p.message);
    if (against.length || !problems.length) this.against = against;
  }

  /** May the card be filled in here? Reasons why not. What the page does not say yet can wait until the order is placed. */
  async check(): Promise<string[]> {
    const problems = await this.#problems(await pageText(this.#page));
    this.#cardAllowed = problems.every((p) => p.missing);
    this.#note(problems);
    return (this.problems = problems.filter((p) => !p.missing).map((p) => p.message));
  }

  /**
   * Call before every click. Once the card is in, any click may place the order, so this is where the purchase is approved
   * or not. The approval is for the page as it is now. A countdown may go on while the page is read, but no amount and no
   * box may change.
   */
  async beforeClick(mayPay = true) {
    this.#approved = null;
    this.#blocked = false;
    this.#refused = false;
    const text = await pageText(this.#page);
    if (!this.#cardAllowed || !mayPay) { this.#trail = [text, ...this.#trail.filter((t) => t !== text)]; return; }
    const attempt = (this.journal.last()?.attempt ?? 0) + 1; // A check made before another payment is worth nothing after it.
    const problems = await this.#problems(text, true);
    this.problems = problems.map((p) => p.message);
    this.#note(problems);
    this.#trail = [text, ...this.#trail.filter((t) => t !== text)];
    if (problems.length || terms(await pageText(this.#page)) !== terms(text)) { this.#refused = true; return; }
    this.#approved = { attempt, totalCents: toCents((await this.#read(text)).read.total)! };
  }

  /**
   * An approval is for one click. Call this if that click failed, and before doing anything else on the page. If the next
   * thing is a click that nobody checked, such as one on a popup, say so: with the card filled in, it may not order anything.
   */
  revoke(unchecked = false) {
    this.#approved = null;
    if (unchecked && this.#cardAllowed) this.#refused = true;
  }

  /** Call after submitting. Settles the attempt only if the page is clear about it. */
  async outcome(): Promise<'ordered' | 'not_ordered' | 'unclear' | 'not_sent'> {
    if (!this.pending()) {
      if (this.ordered()) return 'ordered';
      if (this.#blocked || !this.#cardAllowed) return 'not_sent';
      // No order was seen leaving. If the store says there is one all the same, it went somewhere new. Never buy twice for that.
      const text = await pageText(this.#page);
      const { outcome, orderId } = await readOutcome(text);
      if (outcome !== 'ordered' || !orderId || !text.includes(orderId)) return 'not_sent';
      this.settle('ordered', orderId);
      return 'ordered';
    }
    // This page says nothing about a payment that another worker sent.
    if (!this.#sent) return 'unclear';
    // Small messages to an address nobody knows, such as a popup saying that it was shown, are answered in no time.
    for (const until = Date.now() + 1000; this.#maybe && [...this.#answers.values()].includes(0) && Date.now() < until;) await this.#page.waitForTimeout(50);
    // A server error, or no answer at all, says nothing about the order, whatever the page claims.
    if ([...this.#answers.values()].some((s) => s === 0 || s >= 500)) return 'unclear';
    const text = await pageText(this.#page);
    const { outcome, orderId } = await readOutcome(text);
    if (outcome === 'ordered' && orderId && text.includes(orderId)) { this.settle('ordered', orderId); return 'ordered'; }
    // What went to an unknown address was answered, and the page still asks for the card: it was not the order.
    if (outcome === 'not_ordered' || (this.#maybe && (await cardFields(this.#page)).length)) { this.settle('not_ordered'); return 'not_ordered'; }
    return 'unclear';
  }

  /**
   * Is the lost payment's order on any of these pages? It has to be for the same thing and the same total, placed since
   * the payment left, and not belong to another purchase. If two orders fit, nobody can tell which it is.
   */
  async findOrder(pages: string[]): Promise<string | null> {
    const sent = this.journal.last();
    if (sent?.outcome !== null) return null;
    const since = Date.parse(sent.sentAt) - 2 * 60_000; // Stores often show minutes only, and clocks differ.
    const taken = this.journal.ordersOfOtherPurchases();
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
