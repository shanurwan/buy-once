import type { Page } from 'playwright';
import { click, fillCard, snapshot } from './browser.ts';
import type { Gate } from './gate.ts';
import { pageText } from './page.ts';
import { findControl } from './questions.ts';
import type { Profile, Recipe, Step } from './recipe.ts';

const STEP_TIMEOUT = 1500;
const MAX_REPAIRS = 3;

export class ReplayStopped extends Error {}

const present = async (page: Page, step: Step | undefined) => {
  const selector = step?.do === 'click' ? step.selector : step?.do === 'fill' ? step.fields[0]!.selector : step?.do === 'card' ? '#card' : null;
  return selector !== null && (await page.locator(selector).count()) > 0;
};

/**
 * Repeat a learned checkout. No model runs unless a step fails.
 * With a gate, the replay may repair itself, because the gate checks the result before any money moves.
 * Without one it is a plain script: it does what it learned or it throws.
 */
export async function replay(page: Page, storeUrl: string, recipe: Recipe, profile: Profile, gate?: Gate, samePageOnly = false) {
  let repairs = 0;
  for (const [i, step] of recipe.steps.entries()) {
    if (step.do === 'open') await page.goto(storeUrl + step.path);
    else if (step.do === 'fill') for (const f of step.fields) await page.fill(f.selector, profile[f.from], { timeout: STEP_TIMEOUT });
    else if (step.do === 'card') {
      if (samePageOnly && (await pageText(page)) !== step.pageText) throw new ReplayStopped('the payment page is not the same as last time.');
      const problems = (await gate?.check(step)) ?? [];
      if (problems.length) throw new ReplayStopped(problems.join(' '));
      await fillCard(page);
    } else {
      for (;;) {
        try { await gate?.beforeClick(); await click(page, step.selector, STEP_TIMEOUT); break; } catch (e) {
          if (!gate || gate.pending()) throw e;
          // The popup it used to close is gone, and the next step is ready.
          if (!(await page.locator(step.selector).count()) && (await present(page, recipe.steps[i + 1]))) {
            const next = recipe.steps[i + 1];
            if (next?.do !== 'click' || (await page.locator(next.selector).click({ trial: true, timeout: 500 }).then(() => true, () => false))) break;
          }
          if (++repairs > MAX_REPAIRS) throw new ReplayStopped(`Could not click "${step.label}".`);
          const { selector, why } = await findControl(`click "${step.label}"`, await snapshot(page));
          if (!selector || why === 'none') throw new ReplayStopped(`Could not find "${step.label}".`);
          await gate.beforeClick();
          await click(page, selector, STEP_TIMEOUT);
          if (why === 'same_control') break;
          // An obstacle was closed. If that was the whole point of this step, move on.
          if (!(await page.locator(step.selector).count()) && (await present(page, recipe.steps[i + 1]))) break;
        }
      }
    }
  }
  return { repairs };
}
