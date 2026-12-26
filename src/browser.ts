import { createTool } from '@mastra/core/tools';
import type { Page, Request } from 'playwright';
import { z } from 'zod';
import { CARD } from './card.ts';
import type { Gate } from './gate.ts';
import { pageText } from './page.ts';

const TIMEOUT = 6000;
/** Longer than the store takes to lose a reply, so a click always sees what happened. */
const LOAD_TIMEOUT = 15000;
const NAVIGATION_STARTS = 250;

export type Event = { tool: string; input: unknown; output: string; label?: string; pageText?: string };

/** The page as a model sees it. */
export async function snapshot(page: Page, status?: number) {
  const tree = await page.locator('body').ariaSnapshot();
  const ids = await page.evaluate(() => [...document.querySelectorAll('input,button,a[id]')].map((e) => `#${e.id}`).join(' '));
  return `URL: ${page.url()}${status ? ` (HTTP ${status})` : ''}\n${tree}\nSelectors: ${ids}`;
}

export async function click(page: Page, selector: string, timeout = TIMEOUT) {
  // Listen before clicking, so that a fast load is not missed and the old page is never taken for the new one.
  const quiet = <T>(p: Promise<T>) => p.catch(() => null);
  const navigation = { predicate: (r: Request) => r.isNavigationRequest(), timeout: timeout + LOAD_TIMEOUT };
  const started = quiet(page.waitForEvent('request', navigation));
  const loaded = quiet(page.waitForEvent('load', { timeout: timeout + LOAD_TIMEOUT }));
  const failed = quiet(page.waitForEvent('requestfailed', navigation));
  await page.locator(selector).first().click({ noWaitAfter: true, timeout });
  if (await Promise.race([started, page.waitForTimeout(NAVIGATION_STARTS)])) await Promise.race([loaded, failed]);
}

export async function fillCard(page: Page) {
  for (const [selector, value] of Object.entries(CARD)) await page.fill(selector, value);
}

export function browserTools(page: Page, storeUrl: string, record: (e: Event) => void, gate?: Gate) {
  let status = 0;
  page.setDefaultTimeout(TIMEOUT);
  page.on('response', (r) => { if (r.request().isNavigationRequest()) status = r.status(); });

  const look = () => snapshot(page, status);

  type Extra = Pick<Event, 'label' | 'pageText'>;
  let last: Promise<unknown> = Promise.resolve();

  /** Errors go back to the model as text, as a real browser tool would do. */
  const logged = <I>(tool: string, run: (input: I, extra: Extra) => Promise<string>) => async (input: I) => {
    // A model may ask for several actions at once. There is one browser, so they take turns.
    const turn = last.then(() => run(input, extra));
    const extra: Extra = {};
    last = turn.catch(() => {});
    const output = await turn.catch((e: Error) => `Error: ${e.message.slice(0, 500)}`);
    record({ tool, input, output, ...extra });
    return output;
  };

  return {
    browser_navigate: createTool({
      id: 'browser_navigate', description: 'Open a URL. Returns the page as an accessibility tree.', inputSchema: z.object({ url: z.string() }),
      execute: logged('browser_navigate', async ({ url }: { url: string }) => {
        if (new URL(url).origin !== storeUrl) return 'Error: only the store is reachable from this browser.';
        await page.goto(url, { timeout: LOAD_TIMEOUT });
        return look();
      }),
    }),
    browser_snapshot: createTool({
      id: 'browser_snapshot', description: 'Return the current page as an accessibility tree, with its HTTP status.', inputSchema: z.object({}),
      execute: logged('browser_snapshot', look),
    }),
    browser_click: createTool({
      id: 'browser_click', description: 'Click the element that matches a CSS or Playwright selector. Returns the page afterwards.', inputSchema: z.object({ selector: z.string() }),
      execute: logged('browser_click', async ({ selector }: { selector: string }, extra) => {
        const label = (await page.locator(selector).first().innerText()).trim();
        const paid = gate && !gate.pending();
        await gate?.beforeClick();
        await click(page, selector);
        extra.label = label;
        if (paid && gate.pending()) return `Payment sent. Outcome: ${await gate.outcome()}.\n${await look()}`;
        return look();
      }),
    }),
    browser_fill: createTool({
      id: 'browser_fill', description: 'Fill one or more form fields.', inputSchema: z.object({ fields: z.array(z.object({ selector: z.string(), value: z.string() })) }),
      execute: logged('browser_fill', async ({ fields }: { fields: { selector: string; value: string }[] }) => {
        for (const f of fields) await page.fill(f.selector, f.value);
        return `Filled ${fields.length} fields.`;
      }),
    }),
    card_enter: createTool({
      id: 'card_enter', description: "Fill the user's saved card into the payment form on this page. You never see the number. It does not submit the form.", inputSchema: z.object({}),
      execute: logged('card_enter', async (_: object, extra) => {
        if (!(await page.locator('#card').count())) return 'Error: there are no card fields on this page.';
        extra.pageText = await pageText(page);
        const problems = (await gate?.check()) ?? [];
        if (problems.length) return `Refused: the card was not filled. ${problems.join(' ')}`;
        await fillCard(page);
        return 'Card number, expiry and CVC filled.';
      }),
    }),
  };
}
