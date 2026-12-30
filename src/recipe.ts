import type { Page, Request } from 'playwright';
import type { Event, Target } from './browser.ts';
import { carriesCard, type SavedField } from './card.ts';
import { readCheckout, readOutcome, type Checkout } from './questions.ts';

/** Details that change per buyer are saved as names, never as values. That goes for the text of the pages too. */
export type Profile = Record<'email' | 'name' | 'address' | 'city' | 'state' | 'zip', string> & { phone?: string };
export const DETAILS = {
  email: (p) => p.email, name: (p) => p.name, address: (p) => p.address, city: (p) => p.city, state: (p) => p.state, zip: (p) => p.zip, phone: (p) => p.phone ?? '',
  firstName: (p) => p.name.split(' ')[0]!, lastName: (p) => p.name.split(' ').slice(1).join(' '), stateName: (p) => STATES[p.state] ?? p.state, cityStateZip: (p) => `${p.city}, ${p.state} ${p.zip}`,
} satisfies Record<string, (p: Profile) => string>;
export type Detail = keyof typeof DETAILS;
export const STATES: Record<string, string> = Object.fromEntries('AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming,DC District of Columbia'.split(',').map((s) => [s.slice(0, 2), s.slice(3)]));

export type Step =
  | { do: 'open'; path: string }
  | ({ do: 'click'; checked?: boolean } & Target)
  | { do: 'fill'; fields: (Target & ({ from: Detail } | { value: string }))[] }
  | { do: 'card'; pageText: string; /** Only if the fields have unusual names. */ fields?: SavedField[] };
/** `*` stands for a part that differs per order. The port is left out. `shared`: the store uses this address for other things too. */
export type Address = { host: string; path: string; shared?: boolean };
/** Where the card may go, and the one request that places the order. In many stores the card goes to a payment company first. */
export type Payment = { order: Address; card: Address[]; /** Everything else the store was sent while learning. */ other: Address[] };
/** `pages`: what the small model read on each page on the way, so that it need not read an unchanged page again. */
export type Known = { text: string; read: Checkout };
/** `store`: where this was learned and what was bought there. */
export type Recipe = { store?: { url: string; item: string }; payment: Payment; steps: Step[]; pages: Known[] };

export const addressOf = (url: string): Address => {
  const { hostname, pathname } = new URL(url);
  return { host: hostname, path: pathname.split('/').map((p) => ((/\d/.test(p) && !/^v\d+$/.test(p)) || (p.length >= 10 && (p.match(/[a-z][A-Z]/g)?.length ?? 0) >= 3) ? '*' : p)).join('/') };
};
export const sameAddress = (a: Address, b: Address) => a.host === b.host && a.path === b.path;

/** What a payment company hands back in exchange for a card: long strings without spaces. Whoever holds one can charge the card. */
export const tokensIn = (body: string) => [...body.matchAll(/"([\w-]{10,})"/g)].map((m) => m[1]!).filter((t) => /\d/.test(t));

type Sent = { at: number; address: Address; secret: boolean };
/** Notes where a purchase sends things. Start it before the model begins to shop. */
export function watchRequests(page: Page) {
  const sent: Sent[] = [];
  const tokens = new Set<string>();
  page.context().on('request', (r: Request) => {
    if (r.method() === 'GET' || r.resourceType() === 'ping') return;
    const body = r.postData() ?? '';
    const secret = carriesCard(body) || [...tokens].some((t) => body.includes(t));
    sent.push({ at: Date.now(), address: addressOf(r.url()), secret });
    if (carriesCard(body)) r.response().then((x) => x?.text()).then((t) => tokensIn(t ?? '').forEach((k) => tokens.add(k)), () => {});
  });
  return sent;
}

/** Longest first, so that a full name is found before the first name in it. */
const byLength = (p: Profile) => (Object.keys(DETAILS) as Detail[]).map((k) => [k, DETAILS[k](p)] as const).filter(([, v]) => v).sort((a, b) => b[1].length - a[1].length);
/** The other way round from `withDetails`: what the page said about this shopper becomes a name such as {{city}}. */
export const withoutDetails = (text: string, p: Profile) => byLength(p).reduce((t, [k, v]) => t.replace(new RegExp(`(?<![\\w{])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w}])`, 'g'), () => `{{${k}}}`), text);
export const withDetails = (text: string, p: Profile) => text.replace(/\{\{(\w+)\}\}/g, (all, k: string) => (k in DETAILS ? DETAILS[k as Detail](p) : all));
export const pageFor = ({ text, read }: Known, p: Profile, change = withDetails): Known => ({ text: change(text, p), read: { ...read, shipTo: read.shipTo && change(read.shipTo, p) } });

/**
 * Turn one successful purchase by the model into steps that code can repeat. `contradicts`: does a page, as it was read,
 * speak against what was bought? Then the small model probably misread it, and the other one reads it again.
 */
export async function learn(events: Event[], profile: Profile, sent: Sent[], contradicts?: (page: Known) => boolean): Promise<Recipe> {
  let steps: Step[] = [];
  const nothing = (why: string) => new Error(`${why}, so there is nothing to learn`);
  const useful = events.filter((e) => !/^(Error|Refused)/.test(e.output));
  const card = useful.findLast((e) => e.tool === 'card_enter');
  const clicks = useful.filter((e) => card && e.tool === 'browser_click' && e.startedAt >= card.endedAt);
  const requests = (e: Event) => sent.filter((s) => s.at >= e.startedAt && s.at <= e.endedAt);
  // A review page may come between the card and the order, so not every click after the card pays.
  let pay: Event | undefined;
  for (const e of clicks) if (requests(e).length && (await readOutcome(e.output)).outcome === 'ordered') { pay = e; break; }
  if (!card || !pay) throw nothing('the purchase did not end with a payment');

  const known = (Object.keys(DETAILS) as Detail[]).map((k) => [k, DETAILS[k](profile)] as const).filter(([, v]) => v);
  /** A button that did nothing, because something was missing, and was used again later. Only the last time counts. */
  const inVain = (e: Event) => e.tool === 'browser_click' && e.idle && e.checked === undefined && useful.some((x) => x.tool === 'browser_click' && x.startedAt > e.startedAt && x.startedAt <= pay.startedAt && x.targets?.[0]?.selectors[0] === e.targets?.[0]?.selectors[0]);
  for (const e of useful) {
    if (e.startedAt > pay.startedAt) break;
    if (inVain(e)) continue;
    if (e.tool === 'browser_navigate') {
      const { pathname, search } = new URL((e.input as { url: string }).url);
      if (pathname === '/') steps = []; // The model started over, so what came before was a detour.
      steps.push({ do: 'open', path: pathname + search });
    } else if (e.tool === 'browser_click') steps.push({ do: 'click', ...e.targets![0]!, ...(e.checked === undefined ? {} : { checked: e.checked }) });
    else if (e.tool === 'browser_fill') {
      const fields = (e.input as { fields: { value: string }[] }).fields.slice(0, e.filled).flatMap(({ value }, i) => {
        if (value === '') return [];
        const from = known.find(([, v]) => v === value)?.[0];
        if (!from && known.some(([k, v]) => k !== 'state' && value.includes(v))) throw nothing(`a field was filled with several details at once (${e.targets![i]!.label})`);
        return [{ ...e.targets![i]!, ...(from ? { from } : { value }) }];
      });
      if (fields.length) steps.push({ do: 'fill', fields });
    } else if (e.tool === 'card_enter' && e === card) steps.push({ do: 'card', pageText: withoutDetails(e.pageText ?? '', profile), ...(e.cardForm ? { fields: e.cardForm } : {}) });
  }

  const during = requests(pay);
  // Often the card goes to a payment company, and a second request without it places the order. Statistics that the page
  // was already sending before the card came up are not it.
  const before = (s: Sent) => sent.some((x) => x.at < card.startedAt && sameAddress(x.address, s.address));
  const order = during.findLast((s) => s.secret || !before(s)) ?? during.at(-1);
  if (!order) throw nothing('no payment request was seen');
  const shared = sent.some((s) => s.at < card.startedAt && sameAddress(s.address, order.address));
  const others = (secret: boolean) => sent.filter((s) => s.secret === secret && !sameAddress(s.address, order.address)).map((s) => s.address).filter((a, i, all) => all.findIndex((b) => sameAddress(a, b)) === i);
  const texts = [...new Set(useful.filter((e) => e.startedAt <= pay.startedAt && e.pageText).map((e) => e.pageText!))];
  const pages = await Promise.all(texts.map(async (text) => {
    let page = { text, read: await readCheckout(text) };
    if (contradicts?.(page)) page = { text, read: await readCheckout(text, true) };
    return pageFor(page, profile, withoutDetails);
  }));
  return { payment: { order: { ...order.address, ...(shared ? { shared } : {}) }, card: others(true), other: others(false) }, steps, pages };
}
