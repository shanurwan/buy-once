import type { ElementHandle, Locator, Page } from 'playwright';
import { CARD, cardFields } from './card.ts';

/**
 * What a person would see on the page: its text, and what the form is set to. A ticked box or a changed
 * quantity is not part of the text. Card fields are left out, so a model never gets them.
 * Covers frames and shadow roots, because that is where stores put payment forms.
 */
export async function pageText(page: Page) {
  const parts = await Promise.all(page.frames().map((f) => f.evaluate(() => {
    const roots: (Document | ShadowRoot)[] = [document];
    const pieces: { text: string; box: DOMRect }[] = [];
    const range = document.createRange();
    const walk = (node: Node) => {
      if (node instanceof Text) {
        if (!node.data.trim()) return;
        range.selectNodeContents(node);
        for (const box of [range.getBoundingClientRect()]) if (box.width > 1 && box.height > 1) pieces.push({ text: node.data.replace(/\s+/g, ' '), box });
        return;
      }
      if (node instanceof Element) {
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'SELECT', 'TEXTAREA', 'TEMPLATE', 'IFRAME'].includes(node.tagName) || !(node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || getComputedStyle(node).display === 'contents')) return;
        if (node.shadowRoot) { roots.push(node.shadowRoot); node.shadowRoot.childNodes.forEach(walk); }
      }
      node.childNodes.forEach(walk);
    };
    if (document.body) walk(document.body);
    // Words are joined the way they look: next to each other, with a gap, or on another line.
    let text = '';
    pieces.forEach(({ text: t, box }, i) => {
      const last = pieces[i - 1]?.box;
      const sameLine = last && box.top < last.bottom - 2 && box.bottom > last.top + 2 && box.left >= last.right - 2;
      text += (!last ? '' : !sameLine ? '\n' : box.left - last.right > 1.5 ? ' ' : '') + t;
    });
    const form = roots.flatMap((r) => [...r.querySelectorAll<HTMLInputElement>('input,select,textarea')])
      .filter((e) => !['hidden', 'password', 'submit', 'button', 'image'].includes(e.type) && e.checkVisibility())
      .map((e) => {
        const label = (e.labels?.[0]?.innerText || e.getAttribute('aria-label') || e.placeholder || e.name || '').trim().replace(/\s+/g, ' ');
        const value = e instanceof HTMLSelectElement ? (e.selectedOptions[0]?.text ?? '') : e.type === 'checkbox' || e.type === 'radio' ? (e.checked ? 'ticked' : 'not ticked') : e.value;
        return { label, value };
      });
    return { text, form };
  }).catch(() => ({ text: '', form: [] }))));
  const card = new Set(await cardValues(page));
  const text = parts.map((p) => p.text).join('\n').replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const form = parts.flatMap((p) => p.form).filter((f) => !card.has(f.value) && !/card number|cvc|cvv|security code|expir/i.test(f.label)).map((f) => `${f.label}: ${f.value}`);
  return mask(form.length ? `${text}\n\nForm:\n${form.join('\n')}` : text);
}

const cardValues = async (page: Page) => (await Promise.all((await cardFields(page)).filter((f) => f.kind !== 'holder').map((f) => f.locator.inputValue({ timeout: 500 }).catch(() => '')))).filter(Boolean);

/** Any run of digits that is the card number, however it is spaced. */
export const mask = (text: string) => text.replace(new RegExp([...CARD.number].join('[\\s-]?'), 'g'), '(card number)');

type WithSnapshot = Page & { _snapshotForAI(): Promise<{ full: string }> };

/**
 * The page as a model sees it: every element with a reference, through frames and shadow roots, including plain elements
 * that only look clickable. This is the snapshot that Playwright's own MCP server uses. It is not public API, so the
 * Playwright version is pinned.
 */
export async function snapshot(page: Page, status?: number) {
  const values = await cardValues(page);
  const { full } = await (page as WithSnapshot)._snapshotForAI();
  const tree = full.split('\n').map((line) => {
    // Playwright only marks a box that is ticked. A model should not have to guess what no mark means.
    if (/^\s*- (checkbox|radio|switch)\b/.test(line) && !/\[checked/.test(line)) return line.replace(/ \[ref=/, ' [not ticked] [ref=');
    const m = line.match(/^(\s*- (?:textbox|spinbutton|combobox|searchbox)\b.*?\[ref=\w+\].*?: )"?(.*?)"?$/);
    return m && values.includes(m[2]!) ? `${m[1]}(filled)` : line;
  }).join('\n');
  return mask(`URL: ${page.url()}${status ? ` (HTTP ${status})` : ''}\n${tree}`);
}

/** What was typed or chosen in a form, unlike what is on a button. */
const VALUES = 'input:not([type=submit]):not([type=button]):not([type=reset]), textarea, select';

/** A picture of the page as a model may see it: without what the form is filled in with, and none at all if the page shows the card number as text. */
export async function picture(page: Page, tree: string) {
  if (tree.includes('(card number)')) return undefined;
  return page.screenshot({ type: 'jpeg', quality: 60, style: `:is(${VALUES}) { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; }` });
}

export const byRef = (page: Page, ref: string) => page.locator(`aria-ref=${ref.replace(/^ref=/, '')}`);

/** Click the words, not the middle of the block they stand in: a snapshot folds a line of text and the element inside it into one. */
export async function clickRef(page: Page, ref: string, timeout: number) {
  const target = byRef(page, ref);
  const inner = await target.evaluateHandle((e): Element | null => {
    const same = (c: Element | undefined): c is Element => !!c && (c.textContent ?? '').trim() === (e.textContent ?? '').trim() && !!(e.textContent ?? '').trim();
    let at: Element = e;
    while (at.childElementCount === 1 && same(at.children[0])) at = at.children[0]!;
    return at === e ? null : at;
  });
  const element = inner.asElement() as ElementHandle<Element> | null;
  await (element && !(await target.evaluate((e) => e.matches('button,a,input,label,[role]'))) ? element.click({ noWaitAfter: true, timeout }) : target.click({ noWaitAfter: true, timeout }));
}

export type Control = { ref: string; role: string; name: string };
/** The controls in a snapshot. Plain elements count if the page gives them a hand cursor. */
export function controls(tree: string): Control[] {
  return tree.split('\n').flatMap((line) => {
    const m = line.match(/^\s*- (\w+)(?: "((?:[^"\\]|\\.)*)")?(.*?)\[ref=(\w+)\](.*)$/);
    if (!m) return [];
    const [, role, name, , ref, rest] = m;
    if (!/^(button|link|checkbox|radio|switch|tab|menuitem|option|textbox|combobox|spinbutton|searchbox)$/.test(role!) && !rest!.includes('[cursor=pointer]')) return [];
    return [{ ref: ref!, role: role!, name: (name ?? rest!.match(/: "?(.*?)"?$/)?.[1] ?? '').replace(/\\(.)/g, '$1') }];
  });
}

type WithSelector = Locator & { _resolveSelector(): Promise<{ resolvedSelector: string }> };

/** Ways to find this element again on another day, best first. Generated names are no use, so the visible name is kept too. */
export async function findAgain(target: Locator): Promise<{ selectors: string[]; label: string }> {
  const { resolvedSelector } = await (target as WithSelector)._resolveSelector();
  const label = await target.evaluate((e) => ((e as HTMLElement).innerText || (e as HTMLInputElement).labels?.[0]?.innerText || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 80));
  const cut = resolvedSelector.lastIndexOf('internal:control=enter-frame');
  const frame = cut < 0 ? '' : resolvedSelector.slice(0, cut + 'internal:control=enter-frame'.length) + ' >> ';
  const selectors = [resolvedSelector];
  if (label) selectors.push(`${frame}internal:text=${JSON.stringify(label)}s`);
  return { selectors, label };
}
