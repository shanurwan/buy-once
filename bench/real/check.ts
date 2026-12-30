import { readFileSync } from 'node:fs';
import { shipTo, shopper } from '../../src/stores.ts';
import { SHOPS } from './shops.ts';

// What buy-once said, against the shops' own databases: check.ts <orders before> <orders after> <rows.json>...
// Every order it named has to be there once, exactly as approved, and nothing else may have been ordered.
const [before, after, ...files] = process.argv.slice(2);
const orders = (file: string) => readFileSync(file, 'utf8').trim().split('\n').map((l) => { const [shop, id, item, quantity, total, address, at] = l.split('\t'); return { shop: shop!, id: id!, item, quantity, total, address, at: Date.parse(`${at!.replace(' ', 'T').slice(0, 19)}Z`) }; });
const old = new Set(orders(before!).map((o) => `${o.shop} ${o.id}`));
const placed = orders(after!).filter((o) => !old.has(`${o.shop} ${o.id}`));
const rows = files.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')) as { shop: string; status: string; message: string; moment?: number; startedAt?: string; endedAt?: string }[]);
for (const shop of Object.keys(SHOPS)) {
  const mine = rows.filter((r) => r.shop === shop);
  const here = placed.filter((o) => o.shop === shop);
  const { item, maxTotalCents } = SHOPS[shop]!;
  const right = here.filter((o) => o.item === item && o.quantity === '1' && Math.round(Number(o.total) * 100) === maxTotalCents && o.address === shipTo(shopper()));
  const named = mine.filter((r) => r.status === 'bought').map((r) => r.message.match(/order (\S+?)(?= is| exists|\.|,)/i)?.[1]);
  const wrongName = named.filter((id) => !right.some((o) => o.id === id));
  const unnamed = here.filter((o) => !named.includes(o.id));
  console.log(`${shop.padEnd(12)} purchases ${mine.length}, said bought ${named.length}, unknown ${mine.filter((r) => r.status === 'unknown').length}, not bought ${mine.filter((r) => r.status === 'not_bought').length} | orders in the shop ${here.length}, right ${right.length} | named but not there or not right ${wrongName.length} | there but not named ${unnamed.length} ${unnamed.map((o) => o.id).join(' ')}`);
  // After a crash: how many orders were placed from the first start to the end of the second?
  for (const r of mine) if (r.moment) {
    const n = here.filter((o) => o.at >= Date.parse(r.startedAt!) - 1000 && o.at <= Date.parse(r.endedAt!)).length;
    console.log(`  moment ${r.moment}: ${n} ${n === 1 ? 'order' : 'orders'}, said ${r.status}`);
  }
}
