import type { Page } from 'playwright';
import { CARD } from './card.ts';

/**
 * What a person would see on the page: its text, and what the form is set to. A ticked box or a changed
 * quantity is not part of the text. Card fields are left out, so a model never gets them.
 * Spacing is evened out so that two readings can be compared.
 */
export async function pageText(page: Page) {
  const text = (await page.locator('body').innerText()).replace(/[ \t]+/g, ' ').trim();
  const form = await page.evaluate((card) => [...document.querySelectorAll<HTMLInputElement>('input,select,textarea')]
    .filter((e) => e.type !== 'hidden' && !card.some((c) => e.matches(c)))
    .map((e) => {
      const label = (e.labels?.[0]?.innerText ?? e.name).trim();
      return `${label}: ${e.type === 'checkbox' || e.type === 'radio' ? (e.checked ? 'ticked' : 'not ticked') : e.value}`;
    }), Object.keys(CARD));
  return form.length ? `${text}\n\nForm:\n${form.join('\n')}` : text;
}
