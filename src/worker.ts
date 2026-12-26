import { chromium } from 'playwright';
import { MODES, type Mode, type Purchase } from './buy.ts';

// One purchase in its own process, so that the crash drill can kill a real one.
const [mode, purchase] = process.argv.slice(2);
const browser = await chromium.launch();
await MODES[mode as Mode](browser, JSON.parse(purchase!) as Purchase);
await browser.close();
