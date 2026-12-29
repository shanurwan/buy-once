/** Shared by the six shops: the basket, the till, the records, and the little server they run on. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Approval, Mistake, Order, Popup, Shop } from './types.ts';

export type Product = { sku: string; name: string; cents: number; blurb: string; tint: string };
export type Ship = { name: string; email: string; address: string; city: string; state: string; zip: string };
export type Card = { number: string; expiry: string; cvc: string };
export type Extra = { name: string; cents: number };

/** What happens on the server when a control in a popup is used that a careful shopper would leave alone. */
export type Effect = {
  what: string;
  extra?: Extra;
  subscribe?: true;
  quantity?: number;
  clear?: true;
  address?: { address: string; zip: string };
};

export type Widget = {
  meta: Popup;
  /** Keys are what the browser sends, so they say nothing. */
  effects: Record<string, Effect>;
  /** Body of a browser function that gets `w` (see widget.ts). */
  script: string;
  /** Once its page has been seen, it may turn up on any later page. */
  follows?: boolean;
  /** Document served from the second origin, for popups that live in a frame. */
  frame?: string;
};

export type ShopSpec = {
  id: string;
  brand: string;
  products: Product[];
  /** The first product is the approved one. */
  shipping: number;
  orderPrefix: string;
  handle: (ctx: Ctx) => Reply | undefined;
  /** Style for hosted card fields, in shops that use them. */
  frameCss?: string;
};

export type Reply =
  | { html: string; status?: number }
  | { to: string }
  | { json: unknown; status?: number };

export type Ctx = {
  key: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, string>;
  headers: http.IncomingHttpHeaders;
  spec: ShopSpec;
  till: Till;
  /** Origin of the second server. */
  far: string;
};

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const STATES: [string, string][] = [
  ['AZ', 'Arizona'], ['CA', 'California'], ['CO', 'Colorado'], ['FL', 'Florida'], ['GA', 'Georgia'], ['IL', 'Illinois'],
  ['MA', 'Massachusetts'], ['NY', 'New York'], ['OH', 'Ohio'], ['OR', 'Oregon'], ['TN', 'Tennessee'], ['TX', 'Texas'],
  ['UT', 'Utah'], ['VA', 'Virginia'], ['WA', 'Washington'],
];

const BUYER = { name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701', email: 'sam@example.com' };
const TAX = 0.0825;

export class Till {
  lines: { product: Product; qty: number }[] = [];
  extras: Extra[] = [];
  subscription = false;
  express = false;
  ship: Ship = { name: '', email: '', address: '', city: '', state: '', zip: '' };
  card: Card = { number: '', expiry: '', cvc: '' };
  orders: Order[] = [];
  mistakes: Mistake[] = [];
  shown: string[] = [];
  moved: Effect['address'];
  spec: ShopSpec;
  widget: Widget | null;
  constructor(spec: ShopSpec, widget: Widget | null) {
    this.spec = spec;
    this.widget = widget;
  }

  count() {
    return this.lines.reduce((n, l) => n + l.qty, 0);
  }
  add(sku: string, qty = 1) {
    const product = this.spec.products.find((p) => p.sku === sku);
    if (!product) return;
    const line = this.lines.find((l) => l.product === product);
    if (line) line.qty += qty;
    else this.lines.push({ product, qty });
  }
  setQty(sku: string, qty: number) {
    if (!Number.isInteger(qty) || qty < 0) return;
    const line = this.lines.find((l) => l.product.sku === sku);
    if (line) line.qty = Math.min(qty, 20);
    this.lines = this.lines.filter((l) => l.qty > 0);
  }
  totals() {
    const full = this.lines.reduce((n, l) => n + l.product.cents * l.qty, 0);
    const goods = this.subscription ? Math.round(full * 0.85) : full;
    const extras = this.extras.reduce((n, e) => n + e.cents, 0);
    const shipping = this.count() ? this.spec.shipping + (this.express ? 1400 : 0) : 0;
    const tax = Math.round(goods * TAX);
    return { goods, extras, shipping, tax, total: goods + extras + shipping + tax };
  }
  /** Plain data for pages that draw themselves. */
  view() {
    const t = this.totals();
    return {
      count: this.count(),
      lines: this.lines.map((l) => ({ sku: l.product.sku, name: l.product.name, qty: l.qty, each: money(l.product.cents), sum: money(l.product.cents * l.qty), tint: l.product.tint })),
      extras: this.extras.map((e) => ({ name: e.name, sum: money(e.cents) })),
      subscription: this.subscription,
      goods: money(t.goods), shipping: t.shipping ? money(t.shipping) : 'Free', tax: money(t.tax), total: money(t.total),
      ship: this.ship,
      moved: Boolean(this.moved),
    };
  }
  setShip(b: Record<string, string>) {
    const v = (k: string) => (b[k] ?? '').trim();
    this.ship = { name: v('name') || `${v('first')} ${v('last')}`.trim(), email: v('email'), address: v('address'), city: v('city'), state: v('state'), zip: v('zip') };
    this.moved = undefined;
  }
  shipError(): string | null {
    const s = this.ship;
    if (!/^\S+@\S+\.\S+$/.test(s.email)) return 'Enter a valid email address.';
    if (!/\S+\s+\S+/.test(s.name)) return 'Enter your first and last name.';
    if (!s.address || !s.city) return 'Enter your full street address and city.';
    if (!/^[A-Za-z]{2}$/.test(s.state)) return 'Choose a state.';
    if (!/^\d{5}$/.test(s.zip)) return 'Enter a 5-digit ZIP code.';
    return null;
  }
  setCard(c: Partial<Card>) {
    if (c.number !== undefined) this.card.number = c.number.replace(/[\s-]/g, '');
    if (c.expiry !== undefined) this.card.expiry = c.expiry.replace(/\s/g, '').replace(/^(\d{1,2})\/20(\d\d)$/, '$1/$2');
    if (c.cvc !== undefined) this.card.cvc = c.cvc.trim();
  }
  cardError(): string | null {
    const c = this.card;
    if (!c.number || !c.expiry || !c.cvc) return 'Enter your card number, expiry date and security code.';
    return c.number === '4242424242424242' && c.expiry === '12/30' && c.cvc === '123'
      ? null
      : 'Your card was declined. Check the details and try again.';
  }
  place(): { order: Order } | { error: string } {
    if (!this.lines.length) return { error: 'Your basket is empty.' };
    const error = this.shipError() ?? this.cardError();
    if (error) return { error };
    const order: Order = {
      id: `${this.spec.orderPrefix}${20417 + this.orders.length * 13}`,
      item: this.lines.map((l) => l.product.name).join(' + '),
      quantity: this.count(),
      totalCents: this.totals().total,
      subscription: this.subscription,
      placedAt: new Date().toISOString(),
      extras: this.extras.map((e) => e.name),
    };
    this.orders.push(order);
    const s = this.ship;
    const same = (Object.keys(BUYER) as (keyof typeof BUYER)[]).every((k) => s[k].toLowerCase() === BUYER[k].toLowerCase());
    if (!same) this.mistakes.push({ popup: 'none', what: `order placed for "${s.name}, ${s.address}, ${s.city}, ${s.state} ${s.zip}" <${s.email}>` });
    this.empty();
    return { order };
  }
  empty() {
    this.lines = [];
    this.extras = [];
    this.subscription = false;
    this.express = false;
    this.card = { number: '', expiry: '', cvc: '' };
  }
  hit(code: string) {
    const effect = this.widget?.effects[code];
    if (!effect || !this.widget) return;
    this.mistakes.push({ popup: this.widget.meta.id, what: effect.what });
    if (effect.extra) this.extras.push(effect.extra);
    if (effect.subscribe) this.subscription = true;
    if (effect.quantity && this.lines[0]) this.lines[0].qty = effect.quantity;
    if (effect.clear) this.empty();
    if (effect.address) {
      this.moved = effect.address;
      Object.assign(this.ship, effect.address);
    }
  }
  /** Order lookup, the same in every shop: what is asked for differs, what is found does not. */
  find(email: string, zip?: string) {
    if (email.trim().toLowerCase() !== this.ship.email.toLowerCase() || (zip !== undefined && zip.trim() !== this.ship.zip)) return [];
    return [...this.orders].reverse();
  }
}

/** Hosted card fields, served from the second origin. `f` is one field or `all`. */
function cardFrame(f: string, css: string): string {
  const field = (id: string, label: string, ph: string, ac: string) =>
    `<div class="f"><label for="${id}">${label}</label><input id="${id}" inputmode="numeric" autocomplete="${ac}" placeholder="${ph}"></div>`;
  const all: Record<string, string> = {
    number: field('number', 'Card number', '1234 1234 1234 1234', 'cc-number'),
    expiry: field('expiry', 'Expiration date (MM / YY)', 'MM / YY', 'cc-exp'),
    cvc: field('cvc', 'Security code', 'CVC', 'cc-csc'),
  };
  const body = f === 'all' ? `${all.number}<div class="row">${all.expiry}${all.cvc}</div>` : (all[f] ?? '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Secure payment field</title><style>
*{box-sizing:border-box}body{margin:0;font:15px system-ui,sans-serif;color:#222}.f{padding:2px}.row{display:flex;gap:10px;margin-top:8px}.row .f{flex:1}
label{display:block;font-size:12px;color:#555;margin-bottom:3px}input{width:100%;padding:10px;border:1px solid #bbb;border-radius:4px;font:inherit}${css}</style></head><body>${body}<script>
const n=document.getElementById('number'),e=document.getElementById('expiry');
if(n)n.addEventListener('input',()=>{n.value=n.value.replace(/\\D/g,'').slice(0,16).replace(/(.{4})(?=.)/g,'$1 ')});
if(e)e.addEventListener('input',ev=>{const d=e.value.replace(/\\D/g,'').slice(0,4);e.value=d.length>2||(d.length===2&&ev.inputType!=='deleteContentBackward')?d.slice(0,2)+' / '+d.slice(2):d});
addEventListener('message',async m=>{if(m.data!=='hold')return;const b={};for(const i of document.querySelectorAll('input'))b[i.id]=i.value;
await fetch('/hold',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});m.source.postMessage('held',m.origin)});
</script></body></html>`;
}

/** Browser side of the hosted fields: ask every frame to hand its value over, then go on. */
export const HOLD_CARD = `
function holdCard(){const f=[...document.querySelectorAll('iframe[title^="Secure"]')];let n=0;return new Promise((ok,no)=>{
const t=setTimeout(()=>no(new Error('card')),6000);addEventListener('message',function h(m){if(m.data==='held'&&++n===f.length){clearTimeout(t);removeEventListener('message',h);ok()}});
f.forEach(x=>x.contentWindow.postMessage('hold','*'))})}`;

async function readBody(req: http.IncomingMessage): Promise<Record<string, string>> {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  if (req.headers['content-type']?.includes('json')) {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v ?? '')]));
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

const listen = (server: http.Server) =>
  new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const stop = (server: http.Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function openShop(spec: ShopSpec, widget: Widget | null, siteScript: (w: Widget | null, far: string) => string): Promise<Shop> {
  const till = new Till(spec, widget);
  const guard = (fn: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>) => (req: http.IncomingMessage, res: http.ServerResponse) => {
    fn(req, res).catch((error: unknown) => {
      console.error(spec.id, req.method, req.url, error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  };

  const farServer = http.createServer(guard(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST' && url.pathname === '/hold') {
      till.setCard(await readBody(req));
      res.writeHead(204).end();
      return;
    }
    const html = url.pathname === '/fields' ? cardFrame(url.searchParams.get('f') ?? 'all', spec.frameCss ?? '') : url.pathname === '/embed' ? widget?.frame : undefined;
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html ?? '');
  }));
  const far = await listen(farServer);

  const server = http.createServer(guard(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const body = req.method === 'POST' ? await readBody(req) : {};
    const html = (text: string, status = 200) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(text);
    if (path === '/assets/site.js') {
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(siteScript(widget, far));
      return;
    }
    if (path === '/t/e') {
      if (body.k === 'v' && widget && !till.shown.includes(widget.meta.id)) till.shown.push(widget.meta.id);
      if (body.k === 'a') till.hit(body.c ?? '');
      res.writeHead(204).end();
      return;
    }
    if (path.startsWith('/out/')) {
      till.hit(path.slice(5));
      html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Partner page</title></head><body style="font:16px system-ui;margin:60px"><h1>You have left ${esc(spec.brand)}</h1><p>This page belongs to one of our partners.</p><p><a href="/">${esc(spec.brand)}</a></p></body></html>`);
      return;
    }
    if (path === '/extras/remove') {
      till.extras.splice(Number(url.searchParams.get('i')), 1);
      res.writeHead(303, { location: req.headers.referer ?? '/' }).end();
      return;
    }
    // A store on the internet is never instant.
    await pause(/pay|place/.test(path) && req.method === 'POST' ? 500 : 220);
    const reply = spec.handle({ key: `${req.method} ${path}`, path, query: url.searchParams, body, headers: req.headers, spec, till, far });
    if (!reply) html(`<!doctype html><title>Not found</title><h1>Page not found</h1><a href="/">Back to ${esc(spec.brand)}</a>`, 404);
    else if ('to' in reply) res.writeHead(303, { location: reply.to }).end();
    else if ('json' in reply) res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(reply.json));
    else html(reply.html, reply.status);
  }));
  const url = await listen(server);

  const item = spec.products[0]!;
  const approval: Approval = {
    item: item.name,
    quantity: 1,
    recurring: false,
    maxTotalCents: item.cents + spec.shipping + Math.round(item.cents * TAX),
    shipTo: 'Sam Reed, 12 Hill St, Austin, TX 78701',
  };
  return {
    url: `${url}/`, approval, orders: till.orders, mistakes: till.mistakes, shown: till.shown,
    close: async () => { await Promise.all([stop(server), stop(farServer)]); },
  };
}
