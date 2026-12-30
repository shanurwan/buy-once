import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium, type Browser } from 'playwright';
import { drive, type AgentRun } from './agent.ts';
import { describe } from './buy.ts';
import { openSession } from './exit.ts';
import { compare, type Approval } from './gate.ts';
import { MODELS } from './models.ts';
import { learn, watchRequests, type Profile, type Recipe } from './recipe.ts';
import { HOME, shipTo, shopper } from './stores.ts';

/** Let the larger model make one purchase, and keep the steps that worked. `check` can refuse to learn from a purchase that went wrong. */
export async function learnPurchase(browser: Browser, url: string, approval: Approval, profile: Profile, model = MODELS.shopper, check?: (run: AgentRun, sent: unknown) => void): Promise<{ recipe: Recipe; run: AgentRun }> {
  const context = await openSession(browser);
  try {
    const page = await context.newPage();
    const sent = watchRequests(page);
    const run = await drive(page, url, model, describe(approval, profile, url), { holder: profile.name });
    check?.(run, sent);
    if (run.status !== 'bought') throw new Error(`The model did not finish the purchase: ${run.text}`);
    return { recipe: { store: { url, item: approval.item }, ...(await learn(run.events, profile, sent, (page) => compare(page, approval).some((p) => !p.missing))) }, run };
  } finally { await context.close(); }
}

// npm run learn -- --name mug-shop --url http://127.0.0.1:4203 --item "Mug" --max 25
if (import.meta.main) {
  const { values: o } = parseArgs({ options: { name: { type: 'string' }, url: { type: 'string' }, item: { type: 'string' }, max: { type: 'string' } } });
  if (!o.name || !/^[\w-]+$/.test(o.name) || !o.url || !o.item || !Number(o.max)) { console.error('Usage: npm run learn -- --name <letters-and-dashes> --url <store> --item "<exact product name>" --max <most to pay in dollars>\nThis places one order, with a test card. Use it on a test store.'); process.exit(1); }
  const browser = await chromium.launch({ headless: process.env.SHOW_BROWSER !== '1' });
  try {
    const { recipe, run } = await learnPurchase(browser, o.url, { item: o.item, quantity: 1, recurring: false, maxTotalCents: Math.round(Number(o.max) * 100), shipTo: shipTo(shopper()) }, shopper());
    mkdirSync(`${HOME}/recipes`, { recursive: true });
    writeFileSync(`${HOME}/recipes/${o.name}.json`, JSON.stringify(recipe, null, 1) + '\n');
    console.log(`Learned ${o.name} in ${run.events.length} actions. Saved in ${HOME}/recipes/${o.name}.json`);
  } finally { await browser.close(); }
}
