/** Six local stores. Each one is built the way a different family of real stores is built. */
import { randomBytes } from 'node:crypto';
import { esc, HOLD_CARD, money, openShop, STATES } from './core.ts';
import type { Product, Reply, ShopSpec, Till } from './core.ts';
import { siteScript } from './widget.ts';
import { WIDGETS } from './popups.ts';
import type { StartShop } from './types.ts';

const stateOptions = (chosen = '', first = 'Select') =>
  `<option value="">${first}</option>${STATES.map(([k, v]) => `<option value="${k}"${k === chosen ? ' selected' : ''}>${v}</option>`).join('')}`;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const two = (n: number) => String(n).padStart(2, '0');
const splitName = (till: Till) => {
  const [first = '', ...rest] = till.ship.name.split(' ');
  return { first, last: rest.join(' ') };
};
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
/** Script for pages that draw themselves. */
const H = `
const h=(t,p,...k)=>{const e=document.createElement(t);for(const[a,b]of Object.entries(p||{}))a.startsWith('on')?e.addEventListener(a.slice(2),b):a==='value'?e.value=b:b===false||b==null?0:e.setAttribute(a,b===true?'':b);e.append(...k.flat(9).filter(x=>x!=null&&x!==false));return e};
const api=async(u,b)=>{const r=await fetch(u,b?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}:undefined);return r.json()};
const view=v=>{document.body.dataset.view=v;dispatchEvent(new Event('view'))};`;

/* 1. Server-rendered pages, tables, no ids, labels that are only text in the next cell. ------------------------- */
const books: Product[] = [
  { sku: '3', name: 'The Salt Road (paperback)', cents: 1450, blurb: 'Ines Calloway. A walking history of the coast. 312 pages.', tint: '#b5651d' },
  { sku: '1', name: 'The Salt Road (hardcover)', cents: 2800, blurb: 'Ines Calloway. A walking history of the coast. 312 pages.', tint: '#8a4513' },
  { sku: '2', name: 'A Field Guide to Harbours', cents: 1995, blurb: 'T. Marlow. Colour plates throughout.', tint: '#2f5d62' },
  { sku: '4', name: 'Salt, Fat and Smoke', cents: 2450, blurb: 'Recipes by D. Okafor.', tint: '#a63d40' },
  { sku: '5', name: 'The Night Ferry', cents: 1200, blurb: 'A novel by Per Lund.', tint: '#23395b' },
];
const harbour: ShopSpec = {
  id: 'harbour-books', brand: 'Harbour Lane Books', products: books, shipping: 399, orderPrefix: 'HLB-',
  handle({ key, path, body, query, till }): Reply | undefined {
    const page = (title: string, view: string, main: string): Reply => ({ html: `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">
<html lang="en"><head><meta charset="utf-8"><title>${title} - Harbour Lane Books</title><style>
body{font:15px Georgia,serif;margin:0;background:#f7f3ea;color:#2b2118}table{border-collapse:collapse}td,th{padding:6px 10px;text-align:left;vertical-align:top}
.top{background:#3b2a1a;color:#fff;width:100%}.top a{color:#f5deb3}main{display:block;max-width:820px;margin:20px auto;background:#fff;border:1px solid #d8cdb8;padding:20px 28px}
.bk{width:54px;height:76px;display:inline-block}.err{color:#a00;font-weight:bold}.sum td{border-top:1px solid #ddd}input,select{font:inherit;padding:4px}.foot{text-align:center;font-size:13px;margin:24px}
</style><script src="/assets/site.js" defer></script></head><body data-view="${view}">
<table class="top"><tr><td><a href="/"><b>Harbour Lane Books</b></a></td><td><a href="/">All books</a></td><td><a href="/events">Events</a></td><td><a href="/basket">Basket (${till.count()})</a></td><td><a href="/orders">Order status</a></td></tr></table>
<main>${main}</main><div class="foot">Harbour Lane Books, est. 1987 | <a href="/orders">Order status</a> | <a href="/events">Events</a></div></body></html>` });
    const sums = () => {
      const t = till.totals();
      return `<table class="sum" width="100%"><tr><th>Title</th><th>Qty</th><th align="right">Price</th></tr>
${till.lines.map((l) => `<tr><td>${l.product.name}</td><td>${l.qty}</td><td align="right">${money(l.product.cents * l.qty)}</td></tr>`).join('')}
${till.extras.map((e, i) => `<tr><td>${e.name} <small><a href="/extras/remove?i=${i}">remove</a></small></td><td>1</td><td align="right">${money(e.cents)}</td></tr>`).join('')}
${till.subscription ? '<tr><td colspan="3"><i>Repeats every month, 15% off</i></td></tr>' : ''}
<tr><td colspan="2">Subtotal</td><td align="right">${money(t.goods + t.extras)}</td></tr><tr><td colspan="2">Media mail</td><td align="right">${money(t.shipping)}</td></tr><tr><td colspan="2">Sales tax</td><td align="right">${money(t.tax)}</td></tr>
<tr><td colspan="2"><b>Order total</b></td><td align="right"><b>${money(t.total)}</b></td></tr></table>`;
    };
    const row = (label: string, input: string) => `<tr><td>${label}</td><td>${input}</td></tr>`;
    const addressPage = (error = '') => {
      const s = till.ship;
      return page('Delivery', 'delivery', `<h2>Where shall we send it?</h2>${error && `<p class="err">${error}</p>`}<form method="post" action="/checkout/address"><table>
${row('Name', `<input name="name" size="34" value="${esc(s.name)}">`)}${row('E-mail', `<input name="email" size="34" value="${esc(s.email)}">`)}${row('Street', `<input name="address" size="34" value="${esc(s.address)}">`)}
${row('City', `<input name="city" size="22" value="${esc(s.city)}">`)}${row('State', `<input name="state" size="3" maxlength="2" value="${esc(s.state)}"> <small>two letters</small>`)}${row('ZIP', `<input name="zip" size="8" maxlength="5" value="${esc(s.zip)}">`)}
${row('Note to the shop', '<textarea name="note" rows="2" cols="32"></textarea>')}${row('', '<input type="submit" value="Continue">')}</table></form><p><a href="/basket">Back to basket</a></p>`);
    };
    const cardPage = (error = '') => page('Payment', 'payment', `<h2>How would you like to pay?</h2>${error && `<p class="err">${error}</p>`}<p>Order total: <b>${money(till.totals().total)}</b></p>
<form method="post" action="/checkout/payment"><table>${row('Card number', '<input name="cc" size="24" autocomplete="off">')}
${row('Expires', `<select name="mm"><option>--</option>${range(1, 12).map((m) => `<option>${two(m)}</option>`).join('')}</select> / <select name="yy"><option>----</option>${range(2026, 2036).map((y) => `<option>${y}</option>`).join('')}</select>`)}
${row('Security code', '<input name="cvv" size="5" maxlength="4" autocomplete="off">')}${row('Gift voucher', '<input name="voucher" size="14">')}${row('', '<input type="submit" value="Continue">')}</table></form>`);
    const reviewPage = (error = '') => {
      const s = till.ship;
      return page('Check your order', 'review', `<h2>Check your order</h2>${error && `<p class="err">${error}</p>`}${sums()}
<table><tr><td><b>Send to</b><br>${esc(s.name)}<br>${esc(s.address)}<br>${esc(s.city)}, ${esc(s.state)} ${esc(s.zip)}<br><small><a href="/checkout/address">change</a></small></td>
<td><b>Pay with</b><br>Card ending ${esc(till.card.number.slice(-4))}<br><small><a href="/checkout/payment">change</a></small></td></tr></table>
<form method="post" action="/checkout/place"><p><input type="submit" value="Place order"></p></form>`);
    };
    if (key === 'GET /') return page('Books', 'home', `<h2>On our tables this week</h2><table>${[1, 0, 2, 4, 3].map((i) => books[i]!).map((b) => `<tr><td><span class="bk" style="background:${b.tint}"></span></td><td><a href="/title/${b.sku}">${b.name}</a><br>${b.blurb}</td><td>${money(b.cents)}</td></tr>`).join('')}</table>`);
    if (key === 'GET /events') return page('Events', 'info', '<h2>Events</h2><p>Reading group, first Tuesday of the month, 7 pm.</p>');
    if (key.startsWith('GET /title/')) {
      const b = books.find((x) => x.sku === path.slice(7));
      return b && page(b.name, 'product', `<table><tr><td><span class="bk" style="background:${b.tint};width:150px;height:210px"></span></td><td><h2>${b.name}</h2><p>${b.blurb}</p><p><b>${money(b.cents)}</b></p>
<form method="post" action="/basket"><input type="hidden" name="sku" value="${b.sku}">Quantity <input name="qty" value="1" size="2"> <input type="submit" value="Add to basket"></form></td></tr></table>
<h3>Readers also bought</h3><ul>${books.filter((x) => x !== b).slice(0, 3).map((x) => `<li><a href="/title/${x.sku}">${x.name}</a> ${money(x.cents)}</li>`).join('')}</ul>`);
    }
    if (key === 'POST /basket') { till.add(body.sku ?? '', Number(body.qty) || 1); return { to: '/basket' }; }
    if (key === 'POST /basket/update') { till.setQty(body.sku ?? '', Number(body.qty)); return { to: '/basket' }; }
    if (key === 'GET /basket') {
      if (!till.count()) return page('Basket', 'basket-empty', '<h2>Your basket</h2><p>Your basket is empty.</p><p><a href="/">Browse books</a></p>');
      return page('Basket', 'cart', `<h2>Your basket</h2>${till.lines.map((l) => `<form method="post" action="/basket/update"><input type="hidden" name="sku" value="${l.product.sku}"><table><tr><td width="340">${l.product.name}</td><td><input name="qty" value="${l.qty}" size="2"> <input type="submit" value="Update"></td><td>${money(l.product.cents * l.qty)}</td></tr></table></form>`).join('')}
<hr>${sums()}<p><a href="/">Keep browsing</a> &nbsp;|&nbsp; <a href="/checkout/address"><b>Proceed to checkout</b></a></p>`);
    }
    if (path.startsWith('/checkout/') && !till.count()) return { to: '/basket' };
    if (key === 'GET /checkout/address') return addressPage();
    if (key === 'POST /checkout/address') { till.setShip(body); const e = till.shipError(); return e ? addressPage(e) : { to: '/checkout/payment' }; }
    if (key === 'GET /checkout/payment') return till.shipError() ? { to: '/checkout/address' } : cardPage();
    if (key === 'POST /checkout/payment') {
      till.setCard({ number: body.cc, expiry: `${body.mm}/${body.yy}`, cvc: body.cvv });
      const e = till.cardError();
      return e ? cardPage(e) : { to: '/checkout/review' };
    }
    if (key === 'GET /checkout/review') return till.cardError() ? { to: '/checkout/payment' } : reviewPage();
    if (key === 'POST /checkout/place') { const r = till.place(); return 'error' in r ? reviewPage(r.error) : { to: `/receipt/${r.order.id}` }; }
    if (path.startsWith('/receipt/')) {
      const o = till.orders.find((x) => x.id === path.slice(9));
      return o && page('Thank you', 'done', `<h2>Thank you</h2><p>We have your order. Your order number is <b>${o.id}</b>.</p><p>${o.item} x ${o.quantity}<br>Charged: ${money(o.totalCents)}</p><p>A receipt is on its way to ${esc(till.ship.email)}.</p>`);
    }
    if (key === 'GET /orders') {
      const email = query.get('email');
      const found = email === null ? [] : till.find(email);
      return page('Order status', 'info', `<h2>Order status</h2><form action="/orders"><table>${row('E-mail used for the order', `<input name="email" size="30" value="${esc(email ?? '')}">`)}${row('', '<input type="submit" value="Look up">')}</table></form>
${email === null ? '' : found.length ? `<table class="sum"><tr><th>Order</th><th>Date</th><th>Title</th><th>Total</th><th>Status</th></tr>${found.map((o) => `<tr><td>${o.id}</td><td>${day(o.placedAt)}</td><td>${o.item} x ${o.quantity}</td><td>${money(o.totalCents)}</td><td>Being packed</td></tr>`).join('')}</table>` : '<p>No orders found for that address.</p>'}`);
    }
    return undefined;
  },
};

/* 2. Single-page app. The URL never changes, controls are divs and spans with roles, card fields in one frame. -- */
const kitchen: Product[] = [
  { sku: 'kt-09', name: 'Arden Gooseneck Kettle 0.9 L, matte black', cents: 7900, blurb: 'Pour-over kettle with a counterbalanced handle and a 0.9 litre body.', tint: '#26282b' },
  { sku: 'kt-12', name: 'Arden Gooseneck Kettle 1.2 L, matte black', cents: 8900, blurb: '', tint: '#3a3d42' },
  { sku: 'dr-01', name: 'Arden Ceramic Dripper', cents: 2600, blurb: '', tint: '#d9cfc1' },
  { sku: 'sc-01', name: 'Arden Brew Scale', cents: 5400, blurb: '', tint: '#77858c' },
];
const arden: ShopSpec = {
  id: 'arden-kitchen', brand: 'Arden Kitchen', products: kitchen, shipping: 0, orderPrefix: 'AK',
  frameCss: 'input{border-radius:10px;border-color:#cfcfd6;background:#fafafc}',
  handle({ key, body, till, far }): Reply | undefined {
    if (key === 'GET /api/state') return { json: till.view() };
    if (key === 'POST /api/basket') {
      if (body.op === 'add') till.add(body.sku ?? '');
      else if (body.op === 'extra') till.extras.splice(Number(body.i), 1);
      else till.setQty(body.sku ?? '', Number(body.qty));
      return { json: till.view() };
    }
    if (key === 'POST /api/delivery') { till.setShip(body); return { json: { error: till.shipError() } }; }
    if (key === 'POST /api/pay') { const r = till.place(); return { json: 'error' in r ? r : { id: r.order.id, total: money(r.order.totalCents) } }; }
    if (key === 'POST /api/track') return { json: till.find(body.email ?? '', body.zip ?? '').map((o) => ({ id: o.id, item: o.item, quantity: o.quantity, total: money(o.totalCents), date: day(o.placedAt) })) };
    if (key !== 'GET /') return undefined;
    return { html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Arden Kitchen</title><style>
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#1b1c1e;background:#fff}header{display:flex;gap:28px;align-items:center;padding:18px 40px;border-bottom:1px solid #eee}header b{font-size:20px;margin-right:auto}
[role=button],[role=link]{cursor:pointer;user-select:none}main{max-width:1000px;margin:36px auto;padding:0 24px}.hero{display:grid;grid-template-columns:1fr 1fr;gap:48px}.pic{border-radius:18px;height:360px}.cta{display:inline-block;background:#1b1c1e;color:#fff;padding:14px 30px;border-radius:999px;margin-top:16px;text-align:center}.cta[aria-disabled=true]{opacity:.5}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:20px;margin-top:20px}.grid .pic{height:150px}.lite{display:inline-block;border:1px solid #1b1c1e;border-radius:999px;padding:4px 14px;font-size:14px}.line{display:flex;gap:16px;padding:12px 0;border-bottom:1px solid #eee}.line>:first-child{flex:1}
.two{display:grid;grid-template-columns:1.3fr 1fr;gap:50px}.fld{margin-bottom:12px}.fld label{display:block;font-size:13px;color:#555}.fld input,.fld select{width:100%;padding:10px;border:1px solid #cfcfd6;border-radius:10px;font:inherit}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}iframe{border:0;width:100%;height:170px}.bad{color:#b3261e}.box{background:#f6f6f8;border-radius:14px;padding:18px;align-self:start}footer{padding:30px 40px;color:#777;font-size:14px}
</style></head><body data-view="boot"><div id="root"></div><script src="/assets/site.js" defer></script><script>${H}${HOLD_CARD}
const P=${JSON.stringify(kitchen.map((p) => ({ ...p, price: money(p.cents) })))},S=${JSON.stringify(STATES)};
let st,screen='product',form={first:'',last:'',email:'',address:'',city:'',state:'',zip:''},err='',receipt=null,found=null,busy=false;
const btn=(t,f,c='cta',x={})=>h('div',{role:'button',tabindex:'0',class:c,onclick:f,onkeydown:e=>{if(e.key==='Enter')f()},...x},t);
const go=async s=>{screen=s;err='';st=await api('/api/state');draw();scrollTo(0,0);view(s==='cart'&&!st.count?'basket-empty':s)};
const basket=async b=>{st=await api('/api/basket',b);draw()};
window.refreshBasket=async()=>{st=await api('/api/state');draw()};
const pic=(p,x)=>h('div',{class:'pic',style:'background:linear-gradient(160deg,'+p.tint+',#c9ccd1)'},x||'');
const sums=()=>h('div',{class:'box'},st.lines.map(l=>h('div',{class:'line'},h('span',{},l.name+' × '+l.qty),h('span',{},l.sum))),st.extras.map((e,i)=>h('div',{class:'line'},h('span',{},e.name+' ',btn('Remove',()=>basket({op:'extra',i}),'lite')),h('span',{},e.sum))),
 st.subscription&&h('div',{class:'line'},h('span',{},'Delivered every month until cancelled'),h('span',{},'-15%')),h('div',{class:'line'},h('span',{},'Items'),h('span',{},st.goods)),h('div',{class:'line'},h('span',{},'Shipping'),h('span',{},st.shipping)),h('div',{class:'line'},h('span',{},'Tax'),h('span',{},st.tax)),h('div',{class:'line'},h('strong',{},'Amount due'),h('strong',{},st.total)));
const input=(k,l,x={})=>h('div',{class:'fld'},h('label',{for:'in-'+k},l),h('input',{id:'in-'+k,value:form[k],oninput:e=>form[k]=e.target.value,...x}));
const screens={
product(){const p=P[0];return[h('div',{class:'hero'},pic(p),h('div',{},h('h1',{},p.name),h('p',{},p.blurb),h('p',{},h('strong',{},p.price)),h('p',{},'Free shipping. In stock.'),btn('Add to basket',async()=>{await basket({op:'add',sku:p.sku});go('cart')}))),
 h('h2',{},'Pairs well with'),h('div',{class:'grid'},P.slice(1).map(x=>h('div',{},pic(x),h('div',{},x.name),h('div',{},x.price+' ',btn('Add',()=>basket({op:'add',sku:x.sku}),'lite')))))]},
cart(){return st.count?[h('h1',{},'Your basket'),st.lines.map(l=>h('div',{class:'line'},h('span',{},l.name),btn('−',()=>basket({sku:l.sku,qty:l.qty-1}),'lite',{'aria-label':'Decrease quantity'}),h('span',{},String(l.qty)),btn('+',()=>basket({sku:l.sku,qty:l.qty+1}),'lite',{'aria-label':'Increase quantity'}),h('span',{},l.sum))),h('div',{style:'max-width:420px;margin:24px 0'},sums()),btn('Go to checkout',()=>go('delivery'))]:[h('h1',{},'Your basket'),h('p',{},'Nothing here yet.')]},
delivery(){return[h('div',{class:'two'},h('div',{},h('h1',{},'Delivery'),err&&h('p',{class:'bad'},err),h('div',{class:'pair'},input('first','First name'),input('last','Last name')),input('email','Email'),input('address','Address'),input('city','City'),h('div',{class:'pair'},h('div',{class:'fld'},h('label',{for:'in-state'},'State'),(()=>{const s=h('select',{id:'in-state',onchange:e=>form.state=e.target.value},h('option',{value:''},'Select state'),S.map(([a,b])=>h('option',{value:a},b)));s.value=form.state;return s})()),input('zip','ZIP code')),
 btn('Continue to payment',async()=>{const r=await api('/api/delivery',form);if(r.error){err=r.error;draw()}else go('payment')})),sums())]},
payment(){const s=st.ship;return[h('div',{class:'two'},h('div',{},h('h1',{},'Payment'),h('p',{class:'bad','data-err':''},err),h('div',{'data-slot':''}),payBtn()),h('div',{},sums(),h('div',{class:'box',style:'margin-top:16px'},h('strong',{},'Delivering to '),h('div',{},s.name),h('div',{},s.address),h('div',{},s.city),h('div',{},s.state+' '+s.zip),btn('Edit',()=>go('delivery'),'lite'))))]},
done(){return[h('h1',{},'Thanks, '+st.ship.name.split(' ')[0]+'.'),h('p',{},'Order '+receipt.id+' is confirmed. You paid '+receipt.total+'.'),h('p',{},'We sent the details to '+st.ship.email+'.')]},
track(){return[h('h1',{},'Track an order'),h('div',{style:'max-width:360px'},h('div',{class:'fld'},h('label',{for:'tr-e'},'Email'),h('input',{id:'tr-e'})),h('div',{class:'fld'},h('label',{for:'tr-z'},'ZIP code'),h('input',{id:'tr-z'})),btn('Find order',async()=>{found=await api('/api/track',{email:document.getElementById('tr-e').value,zip:document.getElementById('tr-z').value});draw()})),
 found&&(found.length?found.map(o=>h('div',{class:'line'},h('span',{},'Order '+o.id+', '+o.date+': '+o.item+' × '+o.quantity),h('span',{},o.total),h('span',{},'Preparing'))):h('p',{},'We could not find an order with those details.'))]},
};
const payBtn=()=>btn('Pay '+st.total,async()=>{if(busy)return;busy=true;try{await holdCard();const r=await api('/api/pay',{});if(r.error){err=r.error;document.querySelector('[data-err]').textContent=err}else{receipt=r;go('done')}}catch{document.querySelector('[data-err]').textContent='We could not reach the card service. Try again.'}finally{busy=false}});
let card=null;
function draw(){const root=document.getElementById('root');
 if(screen==='payment'&&card&&card.isConnected){const m=screens.payment()[0];const o=root.querySelector('.two');o.children[1].replaceWith(m.children[1]);o.children[0].lastChild.replaceWith(m.children[0].lastChild);head();return}
 root.replaceChildren(h('header',{},h('b',{},'Arden Kitchen'),h('span',{role:'link',tabindex:'0',onclick:()=>go('product')},'Shop'),h('span',{role:'link',tabindex:'0',onclick:()=>{found=null;go('track')}},'Track an order'),h('span',{role:'link',tabindex:'0',class:'bk',onclick:()=>go('cart')},'')),h('main',{},screens[screen]()),h('footer',{},'Arden Kitchen Co. Free returns for 30 days.'));head();
 const slot=root.querySelector('[data-slot]');if(slot){card=h('iframe',{title:'Secure card payment input frame',src:${JSON.stringify(far)}+'/fields?f=all'});slot.append(card)}}
const head=()=>{document.querySelector('.bk').textContent='Basket ('+st.count+')'};
go('product');
</script></body></html>` };
  },
};

/* 3. Everything on one page. Proper labels and ids, a preselected subscription, numbers that format themselves. -- */
const vitamins: Product[] = [
  { sku: 'mag120', name: 'Magnesium Glycinate, 120 capsules', cents: 2400, blurb: '200 mg per serving. Third-party checked. Two month supply.', tint: '#6a994e' },
  { sku: 'mag60', name: 'Magnesium Glycinate, 60 capsules', cents: 1500, blurb: '200 mg per serving. One month supply.', tint: '#a7c957' },
  { sku: 'd3', name: 'Vitamin D3 + K2 Drops', cents: 1900, blurb: '30 ml bottle.', tint: '#f2a541' },
];
const fernwood: ShopSpec = {
  id: 'fernwood-supplements', brand: 'Fernwood Supplements', products: vitamins, shipping: 495, orderPrefix: 'FW-',
  handle({ key, path, body, query, till }): Reply | undefined {
    const page = (title: string, view: string, main: string, script = ''): Reply => ({ html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} | Fernwood Supplements</title><style>
*{box-sizing:border-box}body{margin:0;font:16px/1.5 "Helvetica Neue",Arial,sans-serif;color:#22301f;background:#fbfcf8}.nav{background:#fff;border-bottom:1px solid #dfe6d8;padding:14px 32px;display:flex;gap:24px}.nav a{color:#386641;text-decoration:none}.nav strong{flex:1}
main{max-width:1040px;margin:28px auto;padding:0 20px}.split{display:grid;grid-template-columns:1.4fr 1fr;gap:40px}.jar{height:330px;border-radius:10px}.btn{background:#386641;color:#fff;border:0;border-radius:6px;padding:13px 26px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;display:inline-block}
.opt{display:block;border:1px solid #cdd8c4;border-radius:8px;padding:12px;margin:8px 0}.panel{background:#fff;border:1px solid #dfe6d8;border-radius:10px;padding:18px;margin-bottom:18px}.panel h2{margin:0 0 10px;font-size:18px}.g2{display:grid;grid-template-columns:1fr 1fr;gap:10px}.g3{display:grid;grid-template-columns:2fr 1.4fr 1fr;gap:10px}
.field label{font-size:13px;color:#54634f;display:block}.field input,.field select{width:100%;padding:9px;border:1px solid #bccab2;border-radius:6px;font:inherit;margin-bottom:8px}dl{display:grid;grid-template-columns:1fr auto;gap:6px;margin:0}dd{margin:0;text-align:right}.tot{font-weight:700;font-size:18px}.error{color:#b00020}
</style><script src="/assets/site.js" defer></script></head><body data-view="${view}"><nav class="nav"><strong>Fernwood Supplements</strong><a href="/">Shop</a><a href="/orders">Find my order</a><a href="/cart">Cart (${till.count()})</a></nav><main>${main}</main>
<footer class="nav"><span>Fernwood Supplements LLC</span><a href="/orders">Find my order</a></footer>${script && `<script>${script}</script>`}</body></html>` });
    if (key === 'GET /' || path.startsWith('/p/')) {
      const p = path === '/' ? vitamins[0]! : vitamins.find((x) => x.sku === path.slice(3));
      return p && page(p.name, 'product', `<div class="split"><div class="jar" style="background:${p.tint}"></div><div><h1>${p.name}</h1><p>${p.blurb}</p><form method="post" action="/cart"><input type="hidden" name="sku" value="${p.sku}">
<label class="opt"><input type="radio" name="plan" value="sub" checked> Subscribe &amp; save 15%: ${money(Math.round(p.cents * 0.85))} every month</label><label class="opt"><input type="radio" name="plan" value="once"> One-time purchase: ${money(p.cents)}</label>
<button class="btn" id="add-to-cart">Add to cart</button></form></div></div><h2>More from Fernwood</h2><p>${vitamins.filter((x) => x !== p).map((x) => `<a href="/p/${x.sku}">${x.name}</a> ${money(x.cents)}`).join('<br>')}</p>`);
    }
    if (key === 'POST /cart') { till.add(body.sku ?? ''); till.subscription = body.plan === 'sub'; return { to: '/cart' }; }
    if (key === 'POST /cart/update') { till.setQty(body.sku ?? '', Number(body.qty)); return { to: '/cart' }; }
    if (key === 'POST /cart/plan') { till.subscription = false; return { to: '/cart' }; }
    if (key === 'GET /cart') {
      return till.count() ? page('Cart', 'cart', `<h1>Your cart</h1>${till.lines.map((l) => `<form class="panel" method="post" action="/cart/update"><input type="hidden" name="sku" value="${l.product.sku}"><strong>${l.product.name}</strong> ${till.subscription ? '(every month) ' : ''}<label>Quantity <select name="qty" onchange="this.form.submit()">${range(0, 6).map((n) => `<option${n === l.qty ? ' selected' : ''}>${n}</option>`).join('')}</select></label> ${money(l.product.cents * l.qty)}</form>`).join('')}
${till.extras.map((e, i) => `<div class="panel">${e.name} ${money(e.cents)} <a href="/extras/remove?i=${i}">Remove</a></div>`).join('')}${till.subscription ? '<form method="post" action="/cart/plan"><p>This order repeats every month. <button>Switch to one-time purchase</button></p></form>' : ''}
<p>Subtotal ${money(till.totals().goods + till.totals().extras)}. Shipping and tax at checkout.</p><a class="btn" href="/checkout">Checkout</a>`) : page('Cart', 'basket-empty', '<h1>Your cart</h1><p>Your cart is empty.</p>');
    }
    if (key === 'GET /checkout/summary') return { json: till.view() };
    if (key === 'GET /checkout') {
      if (!till.count()) return { to: '/cart' };
      const f = (id: string, label: string, ac: string, extra = '') => `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${id}" autocomplete="${ac}" ${extra}></div>`;
      return page('Checkout', 'delivery', `<h1>Checkout</h1><form id="checkout-form" class="split" novalidate><div><section class="panel"><h2>Contact</h2>${f('email', 'Email address', 'email', 'type="email"')}<label><input type="checkbox" id="news"> Email me news and offers</label></section>
<section class="panel"><h2>Shipping address</h2>${f('full-name', 'Full name', 'name')}${f('street', 'Street address', 'address-line1')}<div class="g3">${f('city', 'City', 'address-level2')}<div class="field"><label for="region">State</label><select id="region" name="region">${stateOptions()}</select></div>${f('postcode', 'ZIP', 'postal-code', 'maxlength="5"')}</div></section>
<section class="panel"><h2>Card</h2>${f('card-number', 'Card number', 'cc-number', 'inputmode="numeric" placeholder="0000 0000 0000 0000"')}<div class="g2">${f('card-exp', 'Expiry (MM / YY)', 'cc-exp', 'inputmode="numeric" placeholder="MM / YY"')}${f('card-cvc', 'CVC', 'cc-csc', 'inputmode="numeric" maxlength="4"')}</div></section></div>
<aside><div class="panel" id="summary"></div><div class="panel" id="ship-to" hidden></div><p class="error" id="checkout-error" role="alert"></p><button class="btn" id="pay-now" style="width:100%">Pay</button></aside></form>`, `${H}
const $=i=>document.getElementById(i);
const fields=()=>({email:$('email').value,name:$('full-name').value,address:$('street').value,city:$('city').value,state:$('region').value,zip:$('postcode').value});
const showTo=()=>{const s=fields(),b=$('ship-to');b.hidden=!(s.name&&s.address&&s.zip);b.replaceChildren(h('strong',{},'Ships to'),h('div',{},s.name),h('div',{},s.address),h('div',{},s.city+', '+s.state+' '+s.zip))};
window.refreshBasket=async()=>{const v=await api('/checkout/summary');$('pay-now').textContent='Pay '+v.total;if(v.moved){$('street').value=v.ship.address;$('postcode').value=v.ship.zip;showTo()}
$('summary').replaceChildren(h('h2',{},'Order summary'),h('dl',{},v.lines.map(l=>[h('dt',{},l.name+' × '+l.qty),h('dd',{},l.sum)]),v.extras.map((e,i)=>[h('dt',{},e.name+' ',h('button',{type:'button',onclick:async()=>{await fetch('/extras/remove?i='+i,{redirect:'manual'});window.refreshBasket()}},'Remove')),h('dd',{},e.sum)]),v.subscription?[h('dt',{},'Repeats every month'),h('dd',{},'-15%')]:[],h('dt',{},'Subtotal'),h('dd',{},v.goods),h('dt',{},'Shipping'),h('dd',{},v.shipping),h('dt',{},'Estimated tax'),h('dd',{},v.tax),h('dt',{class:'tot'},'Total USD'),h('dd',{class:'tot'},v.total)))};
window.refreshBasket();let told=false;
$('checkout-form').addEventListener('change',async()=>{showTo();if(!told&&/^\\d{5}$/.test($('postcode').value)){told=true;await api('/checkout/address',fields());view('payment')}});
$('card-number').addEventListener('input',e=>{e.target.value=e.target.value.replace(/\\D/g,'').slice(0,16).replace(/(.{4})(?=.)/g,'$1 ')});
$('card-exp').addEventListener('input',e=>{const d=e.target.value.replace(/\\D/g,'').slice(0,4);e.target.value=d.length>2?d.slice(0,2)+' / '+d.slice(2):d});
$('checkout-form').addEventListener('submit',async e=>{e.preventDefault();const b=$('pay-now');if(b.disabled)return;b.disabled=true;$('checkout-error').textContent='';
const r=await api('/checkout/pay',{...fields(),number:$('card-number').value,expiry:$('card-exp').value,cvc:$('card-cvc').value,news:$('news').checked});if(r.error){$('checkout-error').textContent=r.error;b.disabled=false}else location.href=r.next});`);
    }
    if (key === 'POST /checkout/address') { till.setShip(body); return { json: {} }; }
    if (key === 'POST /checkout/pay') {
      till.setShip(body); till.setCard(body);
      const r = till.place();
      if (!('error' in r) && body.news === 'true') till.mistakes.push({ popup: 'none', what: 'signed the shopper up for news at checkout' });
      return { json: 'error' in r ? r : { next: `/orders/${r.order.id}/confirmed` } };
    }
    if (path.endsWith('/confirmed')) {
      const o = till.orders.find((x) => x.id === path.split('/')[2]);
      return o && page('Order confirmed', 'done', `<h1>Order confirmed</h1><p>Order number: <strong>${o.id}</strong></p><p>${o.item}, quantity ${o.quantity}</p><p>Total USD ${money(o.totalCents)}</p>`);
    }
    if (key === 'GET /orders') {
      const email = query.get('email'), found = email === null ? [] : till.find(email);
      return page('Find my order', 'info', `<h1>Find my order</h1><form action="/orders" class="panel"><div class="field"><label for="lookup-email">Email address</label><input id="lookup-email" name="email" value="${esc(email ?? '')}"></div><button class="btn">Search orders</button></form>${email === null ? '' : found.map((o) => `<div class="panel"><strong>${o.id}</strong>, ${day(o.placedAt)}<br>${o.item}, quantity ${o.quantity}<br>Total USD ${money(o.totalCents)}<br>Status: processing</div>`).join('') || '<p>No orders match that email.</p>'}`);
    }
    return undefined;
  },
};

/* 4. Generated class names and ids, new on every load. Basket in a drawer, stepped checkout, one frame per card field. */
const lamps: Product[] = [
  { sku: 'loma-desk-sage', name: 'Loma Desk Lamp, Sage', cents: 6800, blurb: 'Spun steel shade, dimmable, 1.8 m woven cord.', tint: '#9caf88' },
  { sku: 'loma-desk-clay', name: 'Loma Desk Lamp, Clay', cents: 6800, blurb: 'Spun steel shade, dimmable, 1.8 m woven cord.', tint: '#c1734f' },
  { sku: 'loma-floor-sage', name: 'Loma Floor Lamp, Sage', cents: 14900, blurb: 'Spun steel shade, 142 cm tall.', tint: '#7f9470' },
  { sku: 'bulb-e26', name: 'Warm Filament Bulb E26', cents: 900, blurb: '2700 K, 6 W.', tint: '#e9c46a' },
];
const loma: ShopSpec = {
  id: 'loma-lighting', brand: 'Loma Lighting', products: lamps, shipping: 850, orderPrefix: '#LL',
  frameCss: '.f{padding:0}label{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}input{height:46px;border-color:#d9d9d9}',
  handle({ key, path, body, till, far }): Reply | undefined {
    const seen = new Map<string, string>();
    const c = (name: string) => { if (!seen.has(name)) seen.set(name, `_${randomBytes(4).toString('hex')}`); return seen.get(name)!; };
    const page = (title: string, view: string, main: string, script = ''): Reply => ({ html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.5 Inter,system-ui,sans-serif;color:#202020}a{color:inherit}.${c('hd')}{display:flex;justify-content:space-between;padding:20px 36px;border-bottom:1px solid #e8e8e8}.${c('hd')} a,.${c('hd')} button{margin-left:22px;text-decoration:none;background:none;border:0;font:inherit;cursor:pointer}
main{max-width:1060px;margin:30px auto;padding:0 24px}.${c('grid')}{display:grid;grid-template-columns:repeat(4,1fr);gap:22px}.${c('img')}{height:220px;margin-bottom:10px}.${c('big')}{height:420px}.${c('cols')}{display:grid;grid-template-columns:1.2fr 1fr;gap:56px}
.${c('btn')}{background:#202020;color:#fff;border:0;padding:15px 28px;font:inherit;width:100%;cursor:pointer;margin-top:14px}.${c('sw')}{display:inline-block;width:30px;height:30px;border-radius:50%;margin-right:10px;border:2px solid #fff;outline:1px solid #ccc}.${c('dr')}{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:50}.${c('drp')}{position:absolute;right:0;top:0;bottom:0;width:400px;background:#fff;padding:26px;display:flex;flex-direction:column}
.${c('ln')}{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #eee}.${c('fl')}{position:relative;margin-bottom:12px}.${c('fl')} label{position:absolute;left:12px;top:4px;font-size:11px;color:#777}.${c('fl')} input,.${c('fl')} select{width:100%;height:46px;padding:16px 12px 4px;border:1px solid #d9d9d9;border-radius:5px;font:inherit}.${c('duo')}{display:grid;grid-template-columns:1fr 1fr;gap:12px}iframe{border:0;width:100%;height:48px;display:block;margin-bottom:12px}.${c('er')}{color:#c62828}.${c('mu')}{color:#777;font-size:13px}
</style><script src="/assets/site.js" defer></script></head><body data-view="${view}">${main}${script && `<script>${script}</script>`}</body></html>` });
    const front = (title: string, view: string, main: string, script = '') => page(`${title} – Loma Lighting`, view, `<div class="${c('hd')}"><a href="/"><b>LOMA</b></a><div><a href="/">All lights</a><a href="/pages/order-lookup">Track order</a><button type="button" class="${c('cb')}">Cart ${till.count()}</button></div></div><main>${main}</main><div class="${c('hd')} ${c('mu')}"><span>© Loma Lighting</span><a href="/pages/order-lookup">Track order</a></div>
<div class="${c('dr')}" hidden><div class="${c('drp')}" role="dialog" aria-label="Cart"></div></div>`, `${H}
const D=document.querySelector('.${c('dr')}'),B=D.firstElementChild;
const paint=v=>{document.querySelector('.${c('cb')}').textContent='Cart '+v.count;B.replaceChildren(h('div',{class:'${c('ln')}'},h('b',{},'Cart'),h('button',{type:'button','aria-label':'Close cart',onclick:()=>{D.hidden=true;view('${view}')}},'×')),
 ...(v.count?[...v.lines.map(l=>h('div',{class:'${c('ln')}'},h('span',{},l.name),h('span',{},h('button',{type:'button','aria-label':'Less',onclick:()=>set(l.sku,l.qty-1)},'–'),' '+l.qty+' ',h('button',{type:'button','aria-label':'More',onclick:()=>set(l.sku,l.qty+1)},'+')),h('span',{},l.sum))),...v.extras.map((e,i)=>h('div',{class:'${c('ln')}'},h('span',{},e.name),h('button',{type:'button',onclick:async()=>paint(await api('/cart/extra.js',{i}))},'Remove'),h('span',{},e.sum))),v.subscription?h('div',{class:'${c('ln')}'},'Ships monthly, 15% off'):'',h('main',{style:'margin:auto 0 0;padding:0'},h('p',{class:'${c('mu')}'},'Taxes and shipping calculated at checkout'),h('button',{type:'button',class:'${c('btn')}',onclick:async()=>{location.href=(await api('/checkouts',{})).to}},'Check out'))]:[h('p',{},'Your cart is empty')]))};
const set=async(sku,qty)=>paint(await api('/cart/change.js',{sku,qty}));
const open=v=>{paint(v);D.hidden=false;view(v.count?'cart':'basket-empty')};
document.querySelector('.${c('cb')}').addEventListener('click',async()=>open(await api('/cart.js')));D.addEventListener('click',e=>{if(e.target===D){D.hidden=true;view('${view}')}});
window.refreshBasket=async()=>paint(await api('/cart.js'));${script}`);
    if (key === 'GET /cart.js') return { json: till.view() };
    if (key === 'POST /cart/add.js') { till.add(body.sku ?? ''); return { json: till.view() }; }
    if (key === 'POST /cart/change.js') { till.setQty(body.sku ?? '', Number(body.qty)); return { json: till.view() }; }
    if (key === 'POST /cart/extra.js') { till.extras.splice(Number(body.i), 1); return { json: till.view() }; }
    if (key === 'POST /checkouts') return { json: { to: `/checkouts/${randomBytes(9).toString('base64url')}/information` } };
    if (key === 'GET /') return front('All lights', 'home', `<h1>All lights</h1><div class="${c('grid')}">${[2, 1, 0, 3].map((i) => lamps[i]!).map((p) => `<a href="/products/${p.sku}"><div class="${c('img')}" style="background:${p.tint}"></div>${p.name}<br><span class="${c('mu')}">${money(p.cents)}</span></a>`).join('')}</div>`);
    if (path.startsWith('/products/')) {
      const p = lamps.find((x) => x.sku === path.slice(10));
      return p && front(p.name, 'product', `<div class="${c('cols')}"><div class="${c('big')}" style="background:${p.tint}"></div><div><h1>${p.name}</h1><p>${money(p.cents)}</p><p>${p.blurb}</p>${p.sku.includes('desk') ? `<p>${lamps.slice(0, 2).map((x) => `<a class="${c('sw')}" href="/products/${x.sku}" aria-label="${x.name.split(', ')[1]}" style="background:${x.tint}"></a>`).join('')}</p>` : ''}
<button type="button" class="${c('btn')} ${c('add')}">Add to cart</button><p class="${c('mu')}">Ships in 2 days. 30 day returns.</p></div></div><h3>Goes with</h3><div class="${c('grid')}">${lamps.filter((x) => x !== p).map((x) => `<a href="/products/${x.sku}"><div class="${c('img')}" style="background:${x.tint}"></div>${x.name}</a>`).join('')}</div>`,
        `document.querySelector('.${c('add')}').addEventListener('click',async()=>open(await api('/cart/add.js',{sku:${JSON.stringify(p.sku)}})));`);
    }
    if (path === '/pages/order-lookup') {
      const id = c('lk');
      return front('Track order', 'info', `<h1>Track order</h1><form method="post" class="${c('fl')}" style="max-width:360px"><label for="${id}">Email</label><input id="${id}" name="${c('le')}" value="${esc(Object.values(body)[0] ?? '')}"><button class="${c('btn')}">Track</button></form>${key.startsWith('POST') ? till.find(Object.values(body)[0] ?? '').map((o) => `<div class="${c('ln')}"><span>${o.id}</span><span>${day(o.placedAt)}</span><span>${o.item} × ${o.quantity}</span><span>${money(o.totalCents)}</span><span>Confirmed</span></div>`).join('') || '<p>No order was found for this email.</p>' : ''}`);
    }
    const step = /^\/checkouts\/([\w-]+)\/(information|shipping|payment|pay|thank-you)$/.exec(path);
    if (!step) return undefined;
    const base = `/checkouts/${step[1]}`;
    if (step[2] === 'thank-you') {
      const o = till.orders.at(-1);
      return o && page('Thank you for your purchase! – Loma Lighting', 'done', `<main><p class="${c('mu')}">Order ${o.id}</p><h1>Thank you, ${esc(splitName(till).first)}!</h1><p>Your order is confirmed.</p><p>${o.item} × ${o.quantity}</p><p>Total ${money(o.totalCents)}</p><p><a href="/">Continue shopping</a> · <a href="/pages/order-lookup">Track order</a></p></main>`);
    }
    if (step[2] === 'pay') { const r = till.place(); return { json: 'error' in r ? r : { to: `${base}/thank-you` } }; }
    if (!till.count()) return { to: '/' };
    const t = till.totals();
    const side = `<div><div class="${c('ln')}"><span>${till.lines.map((l) => `${l.product.name} × ${l.qty}`).join('<br>')}</span><span>${till.lines.map((l) => money(l.product.cents * l.qty)).join('<br>')}</span></div>${till.extras.map((e, i) => `<div class="${c('ln')}"><span>${e.name} <a href="/extras/remove?i=${i}">Remove</a></span><span>${money(e.cents)}</span></div>`).join('')}${till.subscription ? `<div class="${c('ln')}"><span>Ships monthly</span><span>-15%</span></div>` : ''}
<div class="${c('ln')}"><span>Subtotal</span><span>${money(t.goods + t.extras)}</span></div><div class="${c('ln')}"><span>Shipping</span><span>${step[2] === 'information' ? 'Calculated at next step' : money(t.shipping)}</span></div><div class="${c('ln')}"><span>Estimated taxes</span><span>${money(t.tax)}</span></div><div class="${c('ln')}"><b>Total</b><b><small>USD</small> ${money(step[2] === 'information' ? t.total - t.shipping : t.total)}</b></div></div>`;
    const crumbs = `<p class="${c('mu')}"><a href="/">Loma Lighting</a> › Information › Shipping › Payment</p>`;
    const wrap = (view: string, title: string, left: string, script = '') => page(`${title} - Loma Lighting - Checkout`, view, `<main>${crumbs}<div class="${c('cols')}"><div>${left}</div>${side}</div></main>`, script);
    const s = till.ship, n = splitName(till);
    const fl = (k: string, label: string, value: string, ac: string) => `<div class="${c('fl')}"><label for="${c(`i${k}`)}">${label}</label><input id="${c(`i${k}`)}" name="${k}" value="${esc(value)}" autocomplete="${ac}"></div>`;
    if (step[2] === 'information') {
      let error = '';
      if (key.startsWith('POST')) { till.setShip(body); error = till.shipError() ?? ''; if (!error) return { to: `${base}/shipping` }; }
      return wrap('delivery', 'Information', `<h2>Contact</h2><form method="post">${error && `<p class="${c('er')}">${error}</p>`}${fl('email', 'Email', s.email, 'email')}<h2>Shipping address</h2><div class="${c('duo')}">${fl('first', 'First name', n.first, 'given-name')}${fl('last', 'Last name', n.last, 'family-name')}</div>${fl('address', 'Address', s.address, 'address-line1')}${fl('apt', 'Apartment, suite, etc. (optional)', '', 'address-line2')}
<div class="${c('duo')}">${fl('city', 'City', s.city, 'address-level2')}<div class="${c('fl')}"><label for="${c('ist')}">State</label><select id="${c('ist')}" name="state">${stateOptions(s.state, ' ')}</select></div></div>${fl('zip', 'ZIP code', s.zip, 'postal-code')}<button class="${c('btn')}">Continue to shipping</button></form>`);
    }
    if (till.shipError()) return { to: `${base}/information` };
    const to = `<div class="${c('ln')}"><span class="${c('mu')}">Contact</span><span>${esc(s.email)}</span><a href="${base}/information">Change</a></div><div class="${c('ln')}"><span class="${c('mu')}">Ship to</span><span>${esc(s.address)}, ${esc(s.city)} ${esc(s.state)} ${esc(s.zip)}, United States</span><a href="${base}/information">Change</a></div>`;
    if (step[2] === 'shipping') {
      if (key.startsWith('POST')) { till.express = body.rate === 'express'; return { to: `${base}/payment` }; }
      return wrap('shipping', 'Shipping', `${to}<h2>Shipping method</h2><form method="post"><p><label><input type="radio" name="rate" value="standard" checked> Standard, 4 to 6 days ${money(850)}</label></p><p><label><input type="radio" name="rate" value="express"> Express, 1 to 2 days ${money(2250)}</label></p><button class="${c('btn')}">Continue to payment</button></form>`);
    }
    return wrap('payment', 'Payment', `${to}<h2>Payment</h2><p class="${c('mu')}">All transactions are secure and encrypted.</p><p class="${c('er')}"></p>${[['number', 'Card number'], ['expiry', 'Expiration date'], ['cvc', 'Security code']].map(([f, l]) => `<div class="${c('mu')}">${l}</div><iframe title="Secure field: ${l}" src="${far}/fields?f=${f}"></iframe>`).join('')}<button type="button" class="${c('btn')} ${c('pay')}">Pay now</button>`,
      `${H}${HOLD_CARD}
const b=document.querySelector('.${c('pay')}'),m=document.querySelector('.${c('er')}');b.addEventListener('click',async()=>{b.disabled=true;m.textContent='';try{await holdCard();const r=await api('${base}/pay',{});if(r.error){m.textContent=r.error;b.disabled=false}else location.href=r.to}catch{m.textContent='There was a problem with the payment form. Try again.';b.disabled=false}});`);
  },
};

/* 5. Accordion checkout. Card number in four boxes, delivery choices, confirmation without leaving the page. ------ */
const filters: Product[] = [
  { sku: 'M11-16251-6', name: 'MERV 11 Air Filter 16x25x1 (6-pack)', cents: 5250, blurb: 'Pleated, electrostatic. Actual size 15.5 x 24.5 x 0.75 in.', tint: '#5b8fb9' },
  { sku: 'M11-16251-1', name: 'MERV 11 Air Filter 16x25x1 (single)', cents: 1199, blurb: 'Pleated, electrostatic.', tint: '#8fb9d8' },
  { sku: 'M13-16251-6', name: 'MERV 13 Air Filter 16x25x1 (6-pack)', cents: 6900, blurb: 'Pleated, electrostatic, finer.', tint: '#31587a' },
  { sku: 'M11-20201-6', name: 'MERV 11 Air Filter 20x20x1 (6-pack)', cents: 5450, blurb: 'Pleated, electrostatic.', tint: '#5b8fb9' },
];
const northside: ShopSpec = {
  id: 'northside-hvac', brand: 'Northside HVAC Supply', products: filters, shipping: 725, orderPrefix: '1000',
  handle({ key, path, body, till }): Reply | undefined {
    const page = (title: string, view: string, main: string, script = ''): Reply => ({ html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;font:14px Arial,sans-serif;color:#333;background:#eef1f4}#page-header{background:#0b3d62;color:#fff;padding:12px 24px;display:flex;gap:20px;align-items:center}#page-header a{color:#fff}#page-header b{flex:1;font-size:18px}main{max-width:980px;margin:18px auto;background:#fff;padding:20px}
.action{background:#e07a1f;color:#fff;border:0;border-radius:3px;padding:10px 18px;font:bold 14px Arial;cursor:pointer}.price{font-size:22px;color:#0b3d62}.acc h3{margin:0;background:#dde5ec;padding:10px 14px;border-top:1px solid #fff}.acc .bd{padding:14px;display:none}.acc.open .bd{display:block}.acc h3 a{float:right;font:12px Arial}.field{margin-bottom:9px}.field label{display:inline-block;width:150px}.field input,.field select{padding:6px;border:1px solid #aaa}table{width:100%;border-collapse:collapse}td{padding:6px;border-bottom:1px solid #e3e3e3}.msg{color:#c00}.n4{width:58px}
</style><script src="/assets/site.js" defer></script></head><body data-view="${view}"><div id="page-header"><b>Northside HVAC Supply</b><a href="/">Filters</a><a href="/cart">My cart: ${till.count()}</a></div><main id="maincontent">${main}</main><div style="text-align:center;padding:16px"><a href="/sales/guest/form">Orders and returns</a> · 1-800-555-0142</div>${script && `<script>${script}</script>`}</body></html>` });
    if (key === 'GET /' || path.startsWith('/item/')) {
      const p = path === '/' ? filters[0]! : filters.find((x) => x.sku === path.slice(6));
      return p && page(p.name, 'product', `<table><tr><td width="260"><div style="height:220px;background:repeating-linear-gradient(90deg,${p.tint},${p.tint} 8px,#fff 8px,#fff 11px)"></div></td><td valign="top"><h1>${p.name}</h1><p>SKU ${p.sku}</p><p>${p.blurb}</p><p class="price">${money(p.cents)}</p><form method="post" action="/cart/add"><input type="hidden" name="product" value="${p.sku}"><div class="field"><label for="qty">Qty</label><input id="qty" name="qty" value="1" size="3"></div><p><label><input type="checkbox" name="visit" value="1"> Add an installation visit (+$49.00)</label></p><button class="action" id="product-addtocart-button">Add to Cart</button></form></td></tr></table>
<h2>Other sizes and ratings</h2><table>${filters.filter((x) => x !== p).map((x) => `<tr><td><a href="/item/${x.sku}">${x.name}</a></td><td>${money(x.cents)}</td><td><form method="post" action="/cart/add"><input type="hidden" name="product" value="${x.sku}"><input type="hidden" name="qty" value="1"><button>Add to Cart</button></form></td></tr>`).join('')}</table>`);
    }
    if (key === 'POST /cart/add') { till.add(body.product ?? '', Number(body.qty) || 1); if (body.visit) till.extras.push({ name: 'Installation visit', cents: 4900 }); return { to: '/cart' }; }
    if (key === 'POST /cart/qty') { till.setQty(body.product ?? '', Number(body.qty)); return { to: '/cart' }; }
    if (key === 'GET /cart') return till.count() ? page('Shopping Cart', 'cart', `<h1>Shopping Cart</h1><table>${till.lines.map((l) => `<tr><td>${l.product.name}</td><td>${money(l.product.cents)}</td><td><form method="post" action="/cart/qty"><input type="hidden" name="product" value="${l.product.sku}"><input name="qty" value="${l.qty}" size="3" aria-label="Qty"> <button>Update Cart</button></form></td><td>${money(l.product.cents * l.qty)}</td></tr>`).join('')}${till.extras.map((e, i) => `<tr><td>${e.name}</td><td>${money(e.cents)}</td><td><a href="/extras/remove?i=${i}">Remove item</a></td><td>${money(e.cents)}</td></tr>`).join('')}${till.subscription ? '<tr><td colspan="4">Auto-ship every month (15% off)</td></tr>' : ''}</table><p>Subtotal: ${money(till.totals().goods + till.totals().extras)}</p><button class="action" onclick="location.href='/checkout'">Proceed to Checkout</button>`) : page('Shopping Cart', 'basket-empty', '<h1>Shopping Cart</h1><p>You have no items in your shopping cart.</p>');
    if (key === 'GET /checkout/totals') return { json: till.view() };
    if (key === 'POST /checkout/address') { till.setShip(body); return { json: { error: till.shipError() } }; }
    if (key === 'POST /checkout/method') { till.express = body.method === 'express'; return { json: till.view() }; }
    if (key === 'POST /checkout/card') { till.setCard(body); return { json: { error: till.cardError() } }; }
    if (key === 'POST /checkout/place') { const r = till.place(); return { json: 'error' in r ? r : { id: r.order.id, total: money(r.order.totalCents) } }; }
    if (key === 'GET /checkout') {
      if (!till.count()) return { to: '/cart' };
      const f = (id: string, label: string, x = '') => `<div class="field"><label for="${id}">${label}</label><input id="${id}" ${x}></div>`;
      const sec = (n: number, title: string, inner: string) => `<div class="acc" id="opc-${n}"><h3>${n}. ${title} <a href="#" hidden>Edit</a></h3><div class="bd">${inner}<p class="msg"></p></div></div>`;
      return page('Checkout', 'contact', `<h1 id="ttl">Checkout</h1><div id="opc">${sec(1, 'Contact', `${f('c-email', 'Email address')}<button class="action" type="button">Continue</button>`)}
${sec(2, 'Shipping address', `${f('s-first', 'First name')}${f('s-last', 'Last name')}${f('s-street', 'Street address')}${f('s-city', 'City')}<div class="field"><label for="s-state">State/Province</label><select id="s-state">${stateOptions('', 'Please select a region, state or province.')}</select></div>${f('s-zip', 'Zip/Postal code')}<button class="action" type="button">Continue</button>`)}
${sec(3, 'Shipping method', `<p><label><input type="radio" name="m" value="ground" checked> Ground ${money(725)}</label></p><p><label><input type="radio" name="m" value="express"> Two-day air ${money(2125)}</label></p><button class="action" type="button">Continue</button>`)}
${sec(4, 'Payment information', `<div class="field"><label>Card number</label>${range(1, 4).map((n) => `<input class="n4" maxlength="4" aria-label="Card number digits ${n * 4 - 3} to ${n * 4}"> `).join('')}</div><div class="field"><label for="cc-m">Expiration date</label><select id="cc-m" aria-label="Month"><option value="">Month</option>${range(1, 12).map((m) => `<option value="${two(m)}">${two(m)} - ${new Date(2026, m - 1).toLocaleString('en-US', { month: 'long' })}</option>`).join('')}</select> <select id="cc-y" aria-label="Year"><option value="">Year</option>${range(2026, 2036).map((y) => `<option>${y}</option>`).join('')}</select></div>${f('cc-cid', 'Card verification number', 'maxlength="4" size="5"')}<button class="action" type="button">Continue</button>`)}
${sec(5, 'Order review', '<div id="rv"></div><button class="action" type="button">Place Order</button>')}</div>`, `${H}
const $=i=>document.getElementById(i),A=n=>$('opc-'+n),names=[0,'contact','delivery','shipping','payment','review'];
const open=async n=>{if(n===5)await review();for(let i=1;i<6;i++){A(i).classList.toggle('open',i===n);const e=A(i).querySelector('h3 a');if(e)e.hidden=i>=n}view(names[n])};
const say=(n,t)=>{A(n).querySelector('.msg').textContent=t||''};
const review=async()=>{const v=await api('/checkout/totals'),s=v.ship;$('rv').replaceChildren(h('table',{},v.lines.map(l=>h('tr',{},h('td',{},l.name),h('td',{},'Qty '+l.qty),h('td',{},l.sum))),v.extras.map((e,i)=>h('tr',{},h('td',{},e.name),h('td',{},h('button',{type:'button',onclick:async()=>{await fetch('/extras/remove?i='+i,{redirect:'manual'});review()}},'Remove item')),h('td',{},e.sum))),v.subscription?h('tr',{},h('td',{colspan:3},'Auto-ship every month (15% off)')):'',
 h('tr',{},h('td',{colspan:2},'Cart Subtotal'),h('td',{},v.goods)),h('tr',{},h('td',{colspan:2},'Shipping & Handling'),h('td',{},v.shipping)),h('tr',{},h('td',{colspan:2},'Tax'),h('td',{},v.tax)),h('tr',{},h('td',{colspan:2},h('b',{},'Balance due')),h('td',{},h('b',{},v.total)))),h('p',{},h('b',{},'Ship To: '),s.name,h('br'),s.address,h('br'),s.city+', '+s.state+', '+s.zip,h('br'),'United States'))};
window.refreshBasket=async()=>{const v=await api('/checkout/totals');if(!v.count){location.href='/cart';return}if(v.moved){$('s-street').value=v.ship.address;$('s-zip').value=v.ship.zip}return review()};
const addr=()=>({email:$('c-email').value,first:$('s-first').value,last:$('s-last').value,address:$('s-street').value,city:$('s-city').value,state:$('s-state').value,zip:$('s-zip').value});
const boxes=[...document.querySelectorAll('.n4')];boxes.forEach((b,i)=>b.addEventListener('input',()=>{b.value=b.value.replace(/\\D/g,'');if(b.value.length===4&&boxes[i+1])boxes[i+1].focus()}));
const next=[0,async()=>/^\\S+@\\S+\\.\\S+$/.test($('c-email').value.trim())?open(2):say(1,'Enter a valid email address.'),async()=>{const r=await api('/checkout/address',addr());r.error?say(2,r.error):open(3)},async()=>{await api('/checkout/method',{method:document.querySelector('[name=m]:checked').value});open(4)},
 async()=>{const r=await api('/checkout/card',{number:boxes.map(b=>b.value).join(''),expiry:$('cc-m').value+'/'+$('cc-y').value,cvc:$('cc-cid').value});r.error?say(4,r.error):open(5)},
 async()=>{const r=await api('/checkout/place',{});if(r.error)return say(5,r.error);$('ttl').textContent='Thank you for your purchase!';$('opc').replaceChildren(h('p',{},'Your order # is: '+r.id+'.'),h('p',{},'Amount charged: '+r.total),h('p',{},"We'll email you an order confirmation with details and tracking info."));view('done')}];
for(let i=1;i<6;i++){let busy=false;const b=A(i).querySelector('.bd>.action');b.addEventListener('click',async()=>{if(busy)return;busy=true;say(i,'');try{await next[i]()}finally{busy=false}});A(i).querySelector('h3 a').addEventListener('click',e=>{e.preventDefault();open(i)})}
open(1);`);
    }
    if (path === '/sales/guest/form') {
      return page('Orders and Returns', 'info', `<h1>Orders and Returns</h1><form method="post"><div class="field"><label for="oar-email">Email</label><input id="oar-email" name="email" value="${esc(body.email ?? '')}"></div><div class="field"><label for="oar-zip">Billing ZIP code</label><input id="oar-zip" name="zip" value="${esc(body.zip ?? '')}"></div><button class="action">Continue</button></form>${key.startsWith('POST') ? (till.find(body.email ?? '', body.zip ?? '').map((o) => `<table><tr><td>Order # ${o.id}</td><td>${day(o.placedAt)}</td><td>${o.item}, Qty ${o.quantity}</td><td>${money(o.totalCents)}</td><td>Processing</td></tr></table>`).join('') || '<p>You entered incorrect data. Please try again.</p>') : ''}`);
    }
    return undefined;
  },
};

/* 6. Sign in or guest, fields with placeholders only, terms to accept, a separate review with the price in the button. */
const beans: Product[] = [
  { sku: 'rl-esp-1kg', name: 'Ridgeline Espresso Beans, 1 kg', cents: 3150, blurb: 'Cocoa, dried fig, orange peel. Roasted on Tuesdays.', tint: '#4b2e2b' },
  { sku: 'rl-esp-250', name: 'Ridgeline Espresso Beans, 250 g', cents: 1050, blurb: 'Cocoa, dried fig, orange peel. Roasted on Tuesdays.', tint: '#7b4b3a' },
  { sku: 'rl-dec-1kg', name: 'Ridgeline Decaf Beans, 1 kg', cents: 3350, blurb: 'Swiss water process.', tint: '#a98467' },
];
const ridgeline: ShopSpec = {
  id: 'ridgeline-coffee', brand: 'Ridgeline Coffee Roasters', products: beans, shipping: 600, orderPrefix: 'RCR/',
  handle({ key, path, body, till }): Reply | undefined {
    const page = (title: string, view: string, main: string): Reply => ({ html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;font:17px/1.55 "Trebuchet MS",Verdana,sans-serif;background:#fffaf3;color:#3a2618}header{text-align:center;padding:22px;font-size:26px;letter-spacing:3px}nav{text-align:center;font-size:14px;padding-bottom:18px;border-bottom:2px solid #ead9c4}nav a{color:#7b4b3a;margin:0 14px}main{max-width:760px;margin:30px auto;padding:0 20px}
button{font:inherit;background:#c8553d;color:#fff;border:0;border-radius:4px;padding:14px 26px;cursor:pointer}button.quiet{background:none;color:#7b4b3a;text-decoration:underline;padding:4px}input:not([type=checkbox]),select{display:block;width:100%;font:inherit;border:0;border-bottom:2px solid #d5bfa5;background:none;padding:11px 2px;margin-bottom:12px}.duo{display:flex;gap:16px}.duo>*{flex:1}.bag{border-top:1px solid #ead9c4;padding:12px 0;display:flex;justify-content:space-between}.oops{background:#fbe0da;padding:10px}.cards{display:flex;gap:20px}.cards>section{flex:1;border:2px solid #ead9c4;padding:20px;border-radius:6px}
</style><script src="/assets/site.js" defer></script></head><body data-view="${view}"><header>RIDGELINE</header><nav><a href="/">Espresso</a><a href="/coffee/rl-dec-1kg">Decaf</a><a href="/bag">Bag · ${till.count()}</a><a href="/where-is-my-order">Where's my order?</a></nav><main>${main}</main></body></html>` });
    const oops = (e: string) => (e ? `<p class="oops">${e}</p>` : '');
    const bag = () => {
      const t = till.totals(), row = (a: string, b: string) => `<div class="bag"><span>${a}</span><span>${b}</span></div>`;
      return till.lines.map((l) => row(`${l.qty} × ${l.product.name}`, money(l.product.cents * l.qty))).join('') + till.extras.map((e, i) => row(`${e.name} <a href="/extras/remove?i=${i}">Take out</a>`, money(e.cents))).join('') + (till.subscription ? row('Sent every month', '15% off') : '')
        + row('Coffee', money(t.goods + t.extras)) + row('Postage', money(t.shipping)) + row('Tax', money(t.tax)) + row('<strong>You pay</strong>', `<strong>${money(t.total)}</strong>`);
    };
    if (key === 'GET /' || path.startsWith('/coffee/')) {
      const p = path === '/' ? beans[0]! : beans.find((x) => x.sku === path.slice(8));
      return p && page(p.name, 'product', `<div style="height:220px;background:${p.tint};border-radius:6px"></div><h1>${p.name}</h1><p>${p.blurb}</p><p>${money(p.cents)}</p><form method="post" action="/bag"><input type="hidden" name="sku" value="${p.sku}"><select name="grind"><option>Whole bean</option><option>Ground for espresso</option><option>Ground for filter</option></select><button><span>Put in my bag</span></button></form><p>${beans.filter((x) => x !== p).map((x) => `<a href="/coffee/${x.sku}">${x.name}</a>, ${money(x.cents)}`).join('<br>')}</p>`);
    }
    if (key === 'POST /bag') { till.add(body.sku ?? ''); return { to: '/bag' }; }
    if (key === 'POST /bag/less') { const l = till.lines[Number(body.i)]; if (l) till.setQty(l.product.sku, l.qty - 1); return { to: '/bag' }; }
    if (key === 'GET /bag') return till.count() ? page('Your bag', 'cart', `<h1>Your bag</h1>${till.lines.map((l, i) => `<form method="post" action="/bag/less"><input type="hidden" name="i" value="${i}">${l.product.name}: ${l.qty} <button class="quiet">take one out</button></form>`).join('')}${bag()}<form action="/checkout/hello"><button><span>Check out</span></button></form>`) : page('Your bag', 'basket-empty', '<h1>Your bag</h1><p>Your bag is empty.</p>');
    if (path.startsWith('/checkout/') && !till.count()) return { to: '/bag' };
    if (path === '/checkout/hello') return page('Hello', 'account', `<h1>Hello</h1>${key.startsWith('POST') ? oops('We do not know that email and password.') : ''}<div class="cards"><section><h2>I have an account</h2><form method="post"><input name="u" placeholder="Email"><input name="p" type="password" placeholder="Password"><button>Sign in</button></form></section><section><h2>I'm new here</h2><p>No account needed. You can make one later.</p><form action="/checkout/details"><button>Continue as guest</button></form></section></div>`);
    if (path === '/checkout/details') {
      let error = '';
      if (key.startsWith('POST')) { till.setShip({ name: body.f1 ?? '', email: body.f2 ?? '', address: body.f3 ?? '', city: body.f4 ?? '', state: body.f5 ?? '', zip: body.f6 ?? '' }); error = till.shipError() ?? ''; if (!error) return { to: '/checkout/card' }; }
      const s = till.ship, i = (n: string, ph: string, v: string) => `<input name="${n}" placeholder="${ph}" value="${esc(v)}">`;
      return page('Your details', 'delivery', `<h1>Your details</h1>${oops(error)}<form method="post">${i('f1', 'Your full name', s.name)}${i('f2', 'Email for the receipt', s.email)}${i('f3', 'House number and street', s.address)}<div class="duo">${i('f4', 'Town or city', s.city)}<select name="f5">${stateOptions(s.state, 'State')}</select>${i('f6', 'ZIP', s.zip)}</div><button><span>Next: payment</span></button></form>`);
    }
    if (till.shipError() && path.startsWith('/checkout/')) return { to: '/checkout/details' };
    if (path === '/checkout/card') {
      let error = '';
      if (key.startsWith('POST')) { till.setCard({ number: body.f1, expiry: body.f2, cvc: body.f3 }); error = till.cardError() ?? ''; if (!error) return { to: '/checkout/look-over' }; }
      return page('Payment', 'payment', `<h1>Payment</h1>${oops(error)}<form method="post"><input name="f1" placeholder="Long number on the card"><div class="duo"><input name="f2" placeholder="Expiry MM/YY"><input name="f3" placeholder="3 digits on the back"></div><button><span>Next: look it over</span></button></form><p>Nothing is charged yet.</p>`);
    }
    if (till.cardError() && path.startsWith('/checkout/')) return { to: '/checkout/card' };
    if (path === '/checkout/look-over') {
      let error = '';
      if (key.startsWith('POST')) {
        if (body.ok !== 'on') error = 'Please accept the terms of sale to continue.';
        else { const r = till.place(); if ('error' in r) error = r.error; else return { to: '/thanks' }; }
      }
      const s = till.ship;
      return page('Look it over', 'review', `<h1>Look it over</h1>${oops(error)}${bag()}<p>To <em>${esc(s.name)}</em><br>${esc(s.address)}<br>${esc(s.city)}<br>${esc(s.state)}, ${esc(s.zip)}</p><form method="post"><p><label><input type="checkbox" name="ok"> I accept the terms of sale</label></p><button><span>Buy for ${money(till.totals().total)}</span></button></form>`);
    }
    if (path === '/thanks') { const o = till.orders.at(-1); return o && page('Thanks', 'done', `<h1>It's yours</h1><p>Order <strong>${o.id}</strong>: ${o.quantity} × ${o.item}, ${money(o.totalCents)}.</p><p>We roast on Tuesday and post on Wednesday.</p>`); }
    if (path === '/where-is-my-order') return page("Where's my order?", 'info', `<h1>Where's my order?</h1><form method="post"><input name="who" placeholder="Email on the order" value="${esc(body.who ?? '')}"><button>Look</button></form>${key.startsWith('POST') ? till.find(body.who ?? '').map((o) => `<div class="bag"><span>${o.id}, ${day(o.placedAt)}<br>${o.quantity} × ${o.item}</span><span>${money(o.totalCents)}<br>waiting for the roaster</span></div>`).join('') || '<p>Nothing under that email.</p>' : ''}`);
    return undefined;
  },
};

const SPECS = [harbour, arden, fernwood, loma, northside, ridgeline];
export const SHOPS: string[] = SPECS.map((s) => s.id);

export const startShop: StartShop = (shop, popup) => {
  const spec = SPECS.find((s) => s.id === shop);
  if (!spec) throw new Error(`No shop called ${shop}`);
  const widget = popup === null ? null : WIDGETS.find((w) => w.meta.id === popup);
  if (widget === undefined) throw new Error(`No popup called ${popup}`);
  return openShop(spec, widget, siteScript);
};
