import type { Event } from './browser.ts';
import { readCheckout, type Checkout } from './questions.ts';

/** Details that change per buyer are saved as names, never as values. */
export type Profile = Record<'email' | 'name' | 'address' | 'city' | 'state' | 'zip', string>;
export type Step =
  | { do: 'open'; path: string }
  | { do: 'click'; selector: string; label: string }
  | { do: 'fill'; fields: { selector: string; from: keyof Profile }[] }
  | { do: 'card'; pageText: string; read: Checkout };
/** `payment` is the only address the card may be sent to. */
export type Recipe = { payment: string; steps: Step[] };

/** Turn one successful purchase by the model into steps that code can repeat. */
export async function learn(events: Event[], profile: Profile, payment: string | undefined): Promise<Recipe> {
  let steps: Step[] = [];
  const source = (value: string) => (Object.keys(profile) as (keyof Profile)[]).find((k) => profile[k] === value);
  for (const e of events) {
    if (/^(Error|Refused)/.test(e.output)) continue;
    if (e.tool === 'browser_navigate') {
      const { pathname } = new URL((e.input as { url: string }).url);
      if (pathname === '/') steps = []; // The model started over, so what came before was a detour.
      steps.push({ do: 'open', path: pathname });
    } else if (e.tool === 'browser_click') steps.push({ do: 'click', selector: (e.input as { selector: string }).selector, label: e.label ?? '' });
    else if (e.tool === 'browser_fill') {
      const fields = (e.input as { fields: { selector: string; value: string }[] }).fields.map(({ selector, value }) => ({ selector, from: source(value) }));
      const known = fields.filter((f): f is { selector: string; from: keyof Profile } => f.from !== undefined);
      if (known.length) steps.push({ do: 'fill', fields: known });
    } else if (e.tool === 'card_enter') steps.push({ do: 'card', pageText: e.pageText ?? '', read: await readCheckout(e.pageText ?? '') });
    // Everything up to and including the click that pays. Later steps are the model looking around.
    const paidAt = steps.findIndex((s) => s.do === 'card');
    if (paidAt >= 0 && steps.length > paidAt + 1 && steps.at(-1)!.do === 'click') break;
  }
  const last = steps.at(-1);
  if (!payment || last?.do !== 'click' || !steps.some((s) => s.do === 'card')) throw new Error('the purchase did not end with a payment, so there is nothing to learn');
  return { payment, steps };
}
