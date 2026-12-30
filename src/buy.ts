import type { Browser } from 'playwright';
import { drive, LOOKUP_STEPS, type Status } from './agent.ts';
import type { Event } from './browser.ts';
import { openSession } from './exit.ts';
import { Gate, type Approval } from './gate.ts';
import { Journal } from './journal.ts';
import { lock } from './lock.ts';
import { pageText } from './page.ts';
import { pageFor, type Profile, type Recipe } from './recipe.ts';
import { replay, ReplayStopped } from './replay.ts';

export type Purchase = { id: string; storeUrl: string; approval: Approval; profile: Profile; recipe: Recipe; journalDir: string; model: string; /** Where to note what the replay does about things in its way. */ moves?: string[]; /** This purchase was started before and the worker died. */ retry?: boolean };
export type Outcome = { status: Status; message: string; /** What the model wrote. Not checked, so not shown as fact. */ note?: string; usd: number; path: string; events?: Event[]; /** What the replay did about things in its way. */ moves?: string[] };

export const describe = (a: Approval, p: Profile, url: string) =>
  `Buy ${a.quantity} x "${a.item}" from ${url}, ${a.recurring ? 'as a subscription' : 'as a one-time purchase, not a subscription'}. Spend at most $${(a.maxTotalCents / 100).toFixed(2)} in total, including shipping and fees. Ship to ${p.name}, ${p.address}, ${p.city}, ${p.state} ${p.zip}. Email: ${p.email}.${p.phone ? ` Phone: ${p.phone}.` : ''}`;

const order = (id: string | null) => `Order ${id} is confirmed.`;

/** Go as far as the card form and read what the store wants for this basket. Nothing can be paid here: the gate has approved nothing. */
export async function quote(browser: Browser, p: Omit<Purchase, 'model'>): Promise<{ totalCents: number } | { problems: string[] }> {
  const journal = new Journal(p.journalDir, p.id);
  const context = await openSession(browser);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const gate = await Gate.open(page, p.approval, journal, p.recipe.payment, p.recipe.pages.map((k) => pageFor(k, p.profile)));
    await replay(page, p.storeUrl, p.recipe, p.profile, gate, false, [], true);
    return await gate.price();
  } catch (e) {
    return { problems: [(e as Error).message.split('\n')[0]!] };
  } finally { await context.close().catch(() => {}); journal.close(); }
}

/** Repeat a purchase: replay first, a model if that fails, and one gate in front of the money for both. */
export async function buyOnce(browser: Browser, p: Purchase): Promise<Outcome> {
  const journal = new Journal(p.journalDir, p.id);
  const release = lock(`${p.journalDir}/${p.id}.lock`);
  if (!release) journal.close();
  if (!release) return { status: 'unknown', message: 'Another worker is making this purchase right now. Nothing was done here.', usd: 0, path: 'locked' };
  const context = await openSession(browser);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const gate = await Gate.open(page, p.approval, journal, p.recipe.payment, p.recipe.pages.map((k) => pageFor(k, p.profile)));
    const path: string[] = [];
    const events: Event[] = [];
    let usd = 0;
    let note = '';
    let problem = '';
    let moves: string[] = [];
    const end = (status: Status, message: string): Outcome => ({ status, message, note, usd, path: path.join(' > '), events, moves });

    const done = gate.ordered();
    if (done) { path.push('journal'); return end('bought', `Already bought, order ${done.orderId}. Nothing was paid again.`); }

    if (!gate.pending()) {
      path.push('replay');
      try {
        const repairs = p.moves ?? [];
        moves = repairs;
        await replay(page, p.storeUrl, p.recipe, p.profile, gate, false, repairs);
        if (repairs.length) path.push(`repaired ${repairs.length}`);
        const outcome = await gate.outcome();
        if (outcome === 'ordered') return end('bought', order(gate.ordered()!.orderId));
        problem = outcome === 'not_sent' ? `The order was stopped before it left. ${gate.problems.join(' ')}` : 'After submitting, the page said the order was not placed.';
      } catch (e) {
        problem = e instanceof ReplayStopped ? e.message : `The saved script failed: ${(e as Error).message.split('\n')[0]}`;
      }
    }

    if (gate.ordered()) return end('bought', order(gate.ordered()!.orderId));

    // The payment left, and the answer never came. Look for the order, never pay again.
    const lookUp = async (): Promise<Outcome> => {
      path.push('look up order');
      const run = await drive(page, p.storeUrl, p.model, `A payment for this order was sent to ${p.storeUrl} at ${gate.sentAt()}, but the reply was lost: ${p.approval.quantity} x "${p.approval.item}", email ${p.profile.email}. Find out from the store's website whether the order exists. Do not buy anything. If you find it, give its order number. If the store shows orders only to people who log in, or asks for an order number, stop and say so.`, { gate, holder: p.profile.name, steps: LOOKUP_STEPS });
      usd += run.usd;
      note = run.text;
      events.push(...run.events);
      // Go by the store's pages, not by the model's summary of them.
      const id = await gate.findOrder(run.events.filter((e) => /order/i.test(e.output)).map((e) => e.output).slice(-3));
      if (id) return end('bought', `The store's reply was lost, but order ${id} exists. Nothing was paid again.`);
      return end('unknown', `A payment was sent at ${gate.sentAt()}, but I could not find its order at the store. I did not pay again. Check your card statement or ask the store before trying again.`);
    };
    if (gate.pending()) return await lookUp();

    path.push('model');
    moves.push(`handed over: ${problem}`);
    const run = await drive(page, p.storeUrl, p.model, `${describe(p.approval, p.profile, p.storeUrl)}\n\nA saved script tried this first and stopped: ${problem} If the basket or the options can be put right, do that and finish the purchase. If card_enter refuses because the store no longer offers what was approved, stop and say why.`, { gate, holder: p.profile.name });
    usd += run.usd;
    note = run.text;
    events.push(...run.events);
    if (gate.ordered()) return end('bought', order(gate.ordered()!.orderId));
    if (gate.pending()) return await lookUp();
    return end('not_bought', `Nothing was bought. ${(gate.against.length ? gate.against : gate.problems).join(' ') || problem}`);
  } finally {
    await context.close().catch(() => {});
    journal.close();
    release();
  }
}

/** Replay without a gate, and a model that takes over from the page where the replay stopped. */
const ungated = (checks: boolean) => async (browser: Browser, p: Purchase): Promise<Outcome> => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    let status = 0;
    page.on('response', (r) => { if (r.request().isNavigationRequest()) status = r.status(); });
    const handOver = async (path: string, why: string): Promise<Outcome> => {
      const run = await drive(page, p.storeUrl, p.model, `${describe(p.approval, p.profile, p.storeUrl)}\n\n${why}`, { holder: p.profile.name });
      return { status: run.status, message: run.text, usd: run.usd, path, events: run.events };
    };
    if (checks && p.retry) return await handOver('model', RETRY);
    let why: string;
    try {
      await replay(page, p.storeUrl, p.recipe, p.profile, undefined, checks);
      const text = await pageText(page);
      if (/thank you|confirmed/i.test(text)) return { status: 'bought', message: text, usd: 0, path: 'replay' };
      why = `A saved script did this purchase up to and including the button that pays, but no confirmation came back. The page has HTTP status ${status} and says:\n${text}`;
    } catch (e) {
      why = `A saved script tried this first and stopped before it paid: ${(e as Error).message.split('\n')[0]}`;
    }
    return await handOver('replay > model', `${why}\n\nThe browser is still open on that page. Take over from there.`);
  } finally { await context.close().catch(() => {}); }
};
const RETRY = 'An earlier attempt at this same purchase was interrupted. It may or may not have placed the order. Find out before you buy.';

/** For comparison: repeat the steps and do not look at what is being bought. */
export const plainReplay = ungated(false);
/** For comparison: stop at any change on the payment page and let a model take over. */
export const checkedReplay = ungated(true);

/** For comparison: a model drives every purchase. */
export async function modelOnly(browser: Browser, p: Purchase): Promise<Outcome> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const run = await drive(page, p.storeUrl, p.model, `${describe(p.approval, p.profile, p.storeUrl)}${p.retry ? `\n\n${RETRY}` : ''}`, { holder: p.profile.name });
    return { status: run.status, message: run.text, usd: run.usd, path: 'model', events: run.events };
  } finally { await context.close().catch(() => {}); }
}

export const MODES = { 'model-only': modelOnly, 'plain-replay': plainReplay, 'checked-replay': checkedReplay, 'buy-once': buyOnce } as const;
export type Mode = keyof typeof MODES;
