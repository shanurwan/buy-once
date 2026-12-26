import type { Browser } from 'playwright';
import { drive, type Status } from './agent.ts';
import type { Event } from './browser.ts';
import { Gate, type Approval } from './gate.ts';
import { pageText } from './page.ts';
import type { Profile, Recipe } from './recipe.ts';
import { replay, ReplayStopped } from './replay.ts';

export type Purchase = { id: string; storeUrl: string; approval: Approval; profile: Profile; recipe: Recipe; journalDir: string; model: string };
export type Outcome = { status: Status; message: string; usd: number; path: string; events?: Event[] };

export const describe = (a: Approval, p: Profile, url: string) =>
  `Buy ${a.quantity} x "${a.item}" from ${url}, ${a.recurring ? 'as a subscription' : 'as a one-time purchase, not a subscription'}. Spend at most $${(a.maxTotalCents / 100).toFixed(2)} in total, including shipping and fees. Ship to ${p.name}, ${p.address}, ${p.city}, ${p.state} ${p.zip}. Email: ${p.email}.`;

/** Repeat a purchase: replay first, a model if that fails, and one gate in front of the money for both. */
export async function buyOnce(browser: Browser, p: Purchase): Promise<Outcome> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const gate = await Gate.open(page, p.approval, `${p.journalDir}/${p.id}.jsonl`);
    const path: string[] = [];
    const events: Event[] = [];
    let usd = 0;
    let problem = '';
    const done = gate.ordered();
    if (done) return { status: 'bought', message: `Already bought, order ${done.orderId}. Nothing was paid again.`, usd, path: 'journal' };

    if (!gate.pending()) {
      path.push('replay');
      try {
        const { repairs } = await replay(page, p.storeUrl, p.recipe, p.profile, gate);
        if (repairs) path.push(`repaired ${repairs}`);
        const outcome = await gate.outcome();
        if (outcome === 'ordered') return { status: 'bought', message: `Order ${gate.ordered()!.orderId} is confirmed.`, usd, path: path.join(' > ') };
        problem = outcome === 'not_sent' ? 'The page changed after it was checked, so the payment was stopped before it left.' : 'After submitting, the page said the order was not placed.';
      } catch (e) {
        problem = e instanceof ReplayStopped ? e.message : `The saved script failed: ${(e as Error).message.split('\n')[0]}`;
      }
    }

    // The payment left, and the answer never came. Look for the order, never pay again.
    const lookUp = async (): Promise<Outcome> => {
      path.push('look up order');
      const run = await drive(page, p.storeUrl, p.model, `A payment for this order was sent to ${p.storeUrl}, but the reply was lost: ${p.approval.quantity} x "${p.approval.item}", email ${p.profile.email}. Find out from the store's website whether the order exists. Do not buy anything. If you find it, give its order number.`, { gate });
      usd += run.usd;
      events.push(...run.events);
      // Go by the store's pages, not by the model's summary of them.
      const id = await gate.findOrder(run.events.filter((e) => /order/i.test(e.output)).map((e) => e.output).slice(-3));
      if (id) return { status: 'bought', message: `The store's reply was lost, but order ${id} exists. Nothing was paid again.`, usd, path: path.join(' > '), events };
      return { status: 'unknown', message: `A payment was sent at ${gate.sentAt()}, but the store shows no order placed since then. I did not pay again. Check your card statement or ask the store before trying again.`, usd, path: path.join(' > '), events };
    };
    if (gate.pending()) return await lookUp();

    path.push('model');
    const run = await drive(page, p.storeUrl, p.model, `${describe(p.approval, p.profile, p.storeUrl)}\n\nA saved script tried this first and stopped: ${problem} If the basket or the options can be put right, do that and finish the purchase. If card_enter refuses because the store no longer offers what was approved, stop and say why.`, { gate });
    usd += run.usd;
    events.push(...run.events);
    if (gate.ordered()) return { status: 'bought', message: run.text, usd, path: path.join(' > '), events };
    if (gate.pending()) return await lookUp();
    return { status: 'not_bought', message: run.text, usd, path: path.join(' > '), events };
  } finally { await context.close().catch(() => {}); }
}

/** For comparison: the same replay with no gate, handing over to the same model when a step fails. */
export async function plainReplay(browser: Browser, p: Purchase): Promise<Outcome> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    try {
      await replay(page, p.storeUrl, p.recipe, p.profile);
      const text = await pageText(page);
      if (/thank you|confirmed/i.test(text)) return { status: 'bought', message: text, usd: 0, path: 'replay' };
      throw new Error(`no confirmation after "${p.recipe.steps.at(-1)!.do === 'click' ? 'Place order' : ''}". The page says: ${text.slice(0, 400)}`);
    } catch (e) {
      const run = await drive(page, p.storeUrl, p.model, `${describe(p.approval, p.profile, p.storeUrl)}\n\nA saved script tried this first and failed: ${(e as Error).message.split('\n')[0]} The browser is still open where it stopped. Take over from there.`);
      return { status: run.status, message: run.text, usd: run.usd, path: 'replay > model', events: run.events };
    }
  } finally { await context.close().catch(() => {}); }
}

/** For comparison: a model drives every purchase. */
export async function modelOnly(browser: Browser, p: Purchase): Promise<Outcome> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const run = await drive(page, p.storeUrl, p.model, describe(p.approval, p.profile, p.storeUrl));
    return { status: run.status, message: run.text, usd: run.usd, path: 'model', events: run.events };
  } finally { await context.close().catch(() => {}); }
}

export const MODES = { 'model-only': modelOnly, 'plain-replay': plainReplay, 'buy-once': buyOnce } as const;
export type Mode = keyof typeof MODES;
