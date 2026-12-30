import { createTool } from '@mastra/core/tools';
import type { Frame, Page, Request } from 'playwright';
import { z } from 'zod';
import { cardFields, complete, fillCard, remember, type SavedField } from './card.ts';
import type { Gate } from './gate.ts';
import { byRef, clickRef, findAgain, mask, pageText, snapshot } from './page.ts';
import { findCardForm } from './questions.ts';

const TIMEOUT = 6000;
/** Longer than the store takes to lose a reply, so a click always sees what happened. */
const LOAD_TIMEOUT = 15000;
const REQUEST_STARTS = 250;
export const RENDER = 100;

export type Target = { selectors: string[]; label: string };
/** `targets` say how to find the same controls again, so that a purchase can be saved as steps. */
export type Event = { tool: string; input: unknown; output: string; startedAt: number; endedAt: number; targets?: Target[]; checked?: boolean; /** The click left the page as it was. */ idle?: boolean; /** How many of the fields took their value. */ filled?: number; pageText?: string; cardForm?: SavedField[] };

/** Do something, then wait until the store has answered: a new page, or the requests that a single-page store sends instead. */
export async function andSettle(page: Page, act: () => Promise<unknown>, starts = REQUEST_STARTS) {
  const open = new Set<Request>();
  let navigating: Request | null = null;
  let quietSince = Date.now();
  const started = (r: Request) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navigating = r;
    else if (!['fetch', 'xhr'].includes(r.resourceType())) return;
    open.add(r);
  };
  const ended = (r: Request) => { if (open.delete(r)) quietSince = Date.now(); };
  // What the last page was still sending, such as statistics, may never be reported as finished. Nobody waits for it.
  const arrived = (f: Frame) => { if (navigating && f === page.mainFrame()) for (const r of open) if (r !== navigating) open.delete(r); };
  const loaded = () => { navigating = null; quietSince = Date.now(); };
  const failed = (r: Request) => { if (r === navigating) navigating = null; ended(r); };
  page.on('request', started).on('requestfinished', ended).on('requestfailed', failed).on('framenavigated', arrived).on('load', loaded);
  try {
    await act();
    quietSince = Date.now();
    const deadline = Date.now() + LOAD_TIMEOUT;
    let wait = starts;
    while (Date.now() < deadline && (navigating || open.size || Date.now() - quietSince < wait)) {
      if (navigating || open.size) wait = RENDER;
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally { page.off('request', started).off('requestfinished', ended).off('requestfailed', failed).off('framenavigated', arrived).off('load', loaded); }
}

/**
 * Is there a card form to fill? If its fields have unusual names, a small model points them out. It sees labels, never
 * what is in them. Returns what it found, so that the next purchase does not have to ask.
 */
export async function findCardFields(page: Page): Promise<{ found: boolean; saved?: SavedField[] }> {
  if (complete(await cardFields(page))) return { found: true };
  const { fields } = await findCardForm(await snapshot(page));
  const saved = await Promise.all(fields.map(async ({ ref, kind }) => ({ kind, ...(await findAgain(byRef(page, ref))) })));
  remember(page, saved);
  return { found: complete(await cardFields(page)), saved };
}

export function browserTools(page: Page, storeUrl: string, record: (e: Event) => void, gate?: Gate, holder = '') {
  let status = 0;
  page.setDefaultTimeout(TIMEOUT);
  page.on('response', (r) => { if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) status = r.status(); });

  const look = () => snapshot(page, status);

  type Extra = Pick<Event, 'targets' | 'checked' | 'idle' | 'filled' | 'pageText' | 'cardForm'>;
  let last: Promise<unknown> = Promise.resolve();

  /** Errors go back to the model as text, as a real browser tool would do. */
  const logged = <I>(tool: string, run: (input: I, extra: Extra) => Promise<string>) => async (input: I) => {
    // A model may ask for several actions at once. There is one browser, so they take turns.
    const extra: Extra = {};
    let startedAt = 0;
    const turn = last.then(() => { startedAt = Date.now(); gate?.revoke(); return run(input, extra); });
    last = turn.catch(() => {});
    const output = await turn.catch((e: Error) => mask(`Error: ${e.message.slice(0, 500)}`));
    record({ tool, input, output, startedAt, endedAt: Date.now(), ...extra });
    return output;
  };
  const ref = z.string().describe('The ref of an element in the last page you were shown, such as e12');

  return {
    browser_navigate: createTool({
      id: 'browser_navigate', description: 'Open a URL. Returns the page as an accessibility tree with a ref for every element.', inputSchema: z.object({ url: z.string() }),
      execute: logged('browser_navigate', async ({ url }: { url: string }) => {
        if (new URL(url).origin !== new URL(storeUrl).origin) return 'Error: only the store is reachable from this browser.';
        // Looking for a lost order, a model once tried the shop's login pages and other people's order numbers.
        if (gate?.pending() && new URL(url).pathname !== '/' && !(await page.locator('a[href]').evaluateAll((links, to) => links.some((a) => (a as HTMLAnchorElement).href === to), new URL(url).href))) return 'Refused. While an order is being looked for, only the home page and links on this page can be opened. Do not guess addresses.';
        await andSettle(page, () => page.goto(url, { timeout: LOAD_TIMEOUT }), RENDER);
        return look();
      }),
    }),
    browser_snapshot: createTool({
      id: 'browser_snapshot', description: 'Return the current page as an accessibility tree, with its HTTP status.', inputSchema: z.object({}),
      execute: logged('browser_snapshot', look),
    }),
    browser_click: createTool({
      id: 'browser_click', description: 'Click an element. Returns the page afterwards.', inputSchema: z.object({ ref }),
      execute: logged('browser_click', async (input: { ref: string }, extra) => {
        const target = byRef(page, input.ref);
        extra.targets = [await findAgain(target)];
        const box = await target.evaluate((e) => e instanceof HTMLInputElement && (e.type === 'checkbox' || e.type === 'radio'));
        extra.pageText = await pageText(page);
        const paid = gate && !gate.pending();
        await gate?.beforeClick();
        await andSettle(page, () => clickRef(page, input.ref, TIMEOUT));
        extra.idle = (await pageText(page)) === extra.pageText;
        if (box) extra.checked = await target.isChecked({ timeout: 500 }).catch(() => true);
        if (paid && gate.pending()) return `Payment sent. Outcome: ${await gate.outcome()}.\n${await look()}`;
        if (gate?.blocked()) return `The order was not sent. ${gate.problems.join(' ')}\n${await look()}`;
        return look();
      }),
    }),
    browser_fill: createTool({
      id: 'browser_fill', description: 'Fill one or more form fields. For a select, give the text of the option.', inputSchema: z.object({ fields: z.array(z.object({ ref, value: z.string() })) }),
      execute: logged('browser_fill', async ({ fields }: { fields: { ref: string; value: string }[] }, extra) => {
        extra.targets = [];
        extra.filled = 0;
        let failed = '';
        await andSettle(page, async () => {
          for (const f of fields) {
            try {
              const target = byRef(page, f.ref);
              extra.targets!.push(await findAgain(target));
              await fillField(target, f.value);
              extra.filled!++;
            } catch (e) { failed = ` The next one, ${f.ref}, could not be filled: ${(e as Error).message.slice(0, 300)}`; return; }
          }
        });
        return `Filled ${extra.filled} of ${fields.length} fields.${failed}\n${await look()}`;
      }),
    }),
    browser_press_key: createTool({
      id: 'browser_press_key', description: 'Press a key, such as Escape.', inputSchema: z.object({ key: z.enum(['Escape', 'Tab', 'PageDown', 'PageUp']) }),
      execute: logged('browser_press_key', async ({ key }: { key: string }) => { await andSettle(page, () => page.keyboard.press(key)); return look(); }),
    }),
    card_enter: createTool({
      id: 'card_enter', description: "Fill the user's saved card into the payment form on this page. You never see the number. It does not submit the form.", inputSchema: z.object({}),
      execute: logged('card_enter', async (_: object, extra) => {
        const form = await findCardFields(page);
        if (!form.found) return 'Error: there is no complete card form on this page.';
        extra.cardForm = form.saved;
        extra.pageText = await pageText(page);
        const problems = (await gate?.check()) ?? [];
        if (problems.length) return `Refused: the card was not filled. ${problems.join(' ')}`;
        await andSettle(page, () => fillCard(page, holder));
        return `Card details filled.\n${await look()}`;
      }),
    }),
  };
}

export async function fillField(target: ReturnType<Page['locator']>, value: string, timeout = TIMEOUT) {
  const kind = await target.evaluate((e) => (e instanceof HTMLInputElement && e.type === 'password' ? 'password' : e.tagName), null, { timeout });
  if (kind === 'password') throw new Error('This is a password. The user has no account here, so do not log in or register.');
  if (kind !== 'SELECT') return target.fill(value, { timeout });
  await target.selectOption({ label: value }, { timeout: 500 }).catch(() => target.selectOption(value, { timeout }));
}
