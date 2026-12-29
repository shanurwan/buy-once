import type { Frame, Locator, Page } from 'playwright';

/** A test card. No model ever sees these values. */
export const CARD = { number: '4242424242424242', month: '12', year: '30', cvc: '123' } as const;

export const FIELD_KINDS = ['number', 'exp', 'month', 'year', 'cvc', 'holder'] as const;
type Kind = (typeof FIELD_KINDS)[number];
/** A card field that a model pointed out, and how to find it again. */
export type SavedField = { kind: Kind; selectors: string[]; label: string };
type Field = { kind: Kind; locator: Locator; tag: string; hint: string; maxLength: number };

/** Standard autocomplete names first, then what people call these fields. */
const KINDS: [Kind, RegExp][] = [
  ['exp', /mm ?\/ ?(yy|aa)/i],
  ['month', /cc-exp-month|(exp\w*|card)[\W_]*(month|mm)\b|^month$/i],
  ['year', /cc-exp-year|(exp\w*|card)[\W_]*(year|yy(yy)?)\b|^year$/i],
  ['cvc', /cc-csc|\bcv[cv]2?\b|\bcsc\b|security code|(card|verification)[\W_]*code/i],
  ['exp', /cc-exp|\bexp(iry|iration|ires|date)?\b|valid (thru|until)/i],
  ['holder', /cc-name|(name on|holder|card)[\W_]*(card|name)\b/i],
  ['number', /cc-number|card[\W_]*(number|num|no)\b|\bpan\b|\bcardnumber\b|^card$|debit or credit card/i],
];

type Raw = { index: number; tag: string; names: string[]; hint: string; maxLength: number };

const saved = new WeakMap<Page, SavedField[]>();
export const remember = (page: Page, fields: SavedField[] | undefined) => { if (fields?.length) saved.set(page, fields); };

export const complete = (fields: { kind: Kind }[]) => {
  const has = (k: Kind) => fields.some((f) => f.kind === k);
  return has('number') && has('cvc') && (has('exp') || (has('month') && has('year')));
};

/** The card fields on this page, by the names that stores usually give them, or else the ones that a model pointed out. */
export async function cardFields(page: Page): Promise<Field[]> {
  const usual = await byUsualNames(page);
  if (complete(usual) || !saved.has(page)) return usual;
  const pointedOut = (await Promise.all(saved.get(page)!.map(async ({ kind, selectors }): Promise<Field[]> => {
    for (const s of selectors) {
      const locator = page.locator(s).filter({ visible: true });
      if ((await locator.count().catch(() => 0)) !== 1) continue;
      const about = await locator.evaluate((e) => ({ tag: e.tagName, hint: e.getAttribute('placeholder') ?? '', maxLength: (e as HTMLInputElement).maxLength ?? -1 }), null, { timeout: 500 }).catch(() => null);
      if (about && ['INPUT', 'SELECT'].includes(about.tag)) return [{ kind, locator, ...about }];
    }
    return [];
  }))).flat();
  return pointedOut.length > usual.length ? pointedOut : usual;
}

/** They may be on the page, in a payment frame, or in a shadow root. Playwright's locators see through all three. */
async function byUsualNames(page: Page): Promise<Field[]> {
  const found = await Promise.all(page.frames().map(async (frame: Frame) => {
    const inputs = frame.locator('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=email]), select');
    const raw: Raw[] = await inputs.evaluateAll((els) => (els as (HTMLInputElement | HTMLSelectElement)[]).map((e, index) => ({
      index, tag: e.tagName, hint: e.getAttribute('placeholder') ?? '', maxLength: 'maxLength' in e ? e.maxLength : -1,
      names: e.checkVisibility() ? [e.autocomplete, e.name, e.id, e.labels?.[0]?.textContent, e.getAttribute('aria-label'), e.getAttribute('placeholder')].map((x) => (x ?? '').trim()).filter(Boolean) : [],
    }))).catch(() => []);
    return raw.flatMap((r) => {
      const kind = KINDS.find(([, re]) => r.names.some((n) => re.test(n.replace(/([a-z])([A-Z])/g, '$1 $2'))))?.[0];
      return kind ? [{ kind, locator: inputs.nth(r.index), tag: r.tag, hint: `${r.names.join(' ')}`, maxLength: r.maxLength }] : [];
    });
  }));
  const fields = found.flat();
  // "Name on card" alone, or a gift card box, is not a card form.
  return fields.some((f) => f.kind === 'number') ? fields : [];
}

const digits = (s: string) => s.replace(/\D/g, '');

async function type(field: Field, value: string) {
  if (field.tag === 'SELECT') {
    const options = await field.locator.locator('option').evaluateAll((els) => (els as HTMLOptionElement[]).map((e) => ({ value: e.value, text: e.text })));
    const n = Number(value);
    const pick = options.find((o) => [o.value, o.text].some((t) => /\d/.test(t) && [n, 2000 + n].includes(Number(digits(t)))));
    if (!pick) throw new Error(`no option for the card's ${field.kind}`);
    return void (await field.locator.selectOption(pick.value));
  }
  await field.locator.fill(value);
  // Some fields format what is typed and ignore a value that arrives at once.
  if (digits(await field.locator.inputValue()) !== digits(value)) {
    await field.locator.fill('');
    await field.locator.pressSequentially(value);
  }
}

export async function fillCard(page: Page, holder = '') {
  const fields = await cardFields(page);
  if (!fields.length) throw new Error('there are no card fields on this page');
  // Playwright quotes what it was typing in its errors, and errors go to a model.
  try { await fillFields(fields, holder); } catch { throw new Error('a card field could not be filled in'); }
}

async function fillFields(fields: Field[], holder: string) {
  const numbers = fields.filter((f) => f.kind === 'number');
  const split = numbers.length === 4;
  let part = 0;
  for (const f of fields) {
    if (f.kind === 'number') await type(f, split ? CARD.number.slice(part * 4, ++part * 4) : CARD.number);
    else if (f.kind === 'exp') await type(f, `${CARD.month}/${/yyyy/i.test(f.hint) ? '20' : ''}${CARD.year}`);
    else if (f.kind === 'month') await type(f, CARD.month);
    else if (f.kind === 'year') await type(f, f.maxLength === 4 || /yyyy/i.test(f.hint) ? `20${CARD.year}` : CARD.year);
    else if (f.kind === 'cvc') await type(f, CARD.cvc);
    else await f.locator.fill(holder);
  }
}

/** True if the text carries the card number, whatever it is wrapped in. */
export function carriesCard(text: string) {
  let plain = text;
  try { plain = decodeURIComponent(text.replace(/\+/g, ' ')); } catch { /* not URL-encoded */ }
  // Four boxes of four digits arrive as four values.
  const split = new RegExp(CARD.number.match(/.{4}/g)!.join('[^]{0,24}?'));
  return [text, plain].some((t) => digits(t).includes(CARD.number) || split.test(t));
}
