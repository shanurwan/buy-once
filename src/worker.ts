import { chromium } from 'playwright';
import { MODES, type Mode, type Purchase } from './buy.ts';

// One purchase in its own process, so that a crash can be a real one. Prints the outcome.
const [mode, purchase] = process.argv.slice(2);
const browser = await chromium.launch();
const { events: _, ...outcome } = await MODES[mode as Mode](browser, JSON.parse(purchase!) as Purchase);
await browser.close();
console.log(JSON.stringify(outcome));
