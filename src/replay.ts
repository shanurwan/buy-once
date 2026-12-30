import type { Locator, Page } from 'playwright';
import { andSettle, fillField, findCardFields, RENDER, type Target } from './browser.ts';
import { cardFields, complete, fillCard, remember } from './card.ts';
import type { Gate } from './gate.ts';
import { byRef, clickRef, controls, pageText, picture, snapshot } from './page.ts';
import { nextMove } from './questions.ts';
import { DETAILS, withDetails, type Profile, type Recipe, type Step } from './recipe.ts';

const STEP_TIMEOUT = 1500;
const CLICK_TIMEOUT = 800;
const MOVES_PER_STEP = 6;
const NOTICE = 6000;
/** From this move on, the model also gets a picture. Most popups do not need one. */
const PICTURE_FROM = 1;

export class ReplayStopped extends Error {}

/** The one visible control that a step means. Two that fit are as bad as none: one of them may belong to a popup. */
async function locate(page: Page, target: Target, timeout: number): Promise<Locator> {
  const deadline = Date.now() + timeout;
  for (;;) {
    for (const s of target.selectors) {
      const visible = page.locator(s).filter({ visible: true });
      if ((await visible.count().catch(() => 0)) === 1) return visible;
    }
    if (Date.now() > deadline) throw new Error(`"${target.label}" is not there, or not only once`);
    await page.waitForTimeout(50);
  }
}

/** Position and size of the controls that have no name, which is all there is to tell a close icon by. */
async function unnamed(page: Page, tree: string) {
  const some = controls(tree).filter((c) => !c.name).slice(0, 25);
  const boxes = await Promise.all(some.map(async (c) => ({ c, box: await byRef(page, c.ref).boundingBox({ timeout: 300 }).catch(() => null) })));
  const lines = boxes.flatMap(({ c, box }) => (box ? [`${c.ref}: ${c.role} at ${Math.round(box.x)},${Math.round(box.y)}, ${Math.round(box.width)}x${Math.round(box.height)}`] : []));
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  return lines.length ? `\n\nControls without a name (window ${width}x${height}):\n${lines.join('\n')}` : '';
}

/** What a person would see on top of the control. Null if nothing is, or if the control is not there. */
const inFront = (target: Locator) => target.evaluate((e) => {
  const { left, top, width, height } = e.getBoundingClientRect();
  const root = e.getRootNode() as Document | ShadowRoot;
  let over = root.elementFromPoint(left + width / 2, top + height / 2);
  if (!over || e.contains(over) || over.contains(e)) return null;
  while (over.parentElement && !over.parentElement.contains(e)) over = over.parentElement;
  return ((over as HTMLElement).innerText || over.getAttribute('title') || over.getAttribute('aria-label') || `a ${over.tagName.toLowerCase()} without text`).trim().replace(/\s+/g, ' ').slice(0, 200);
}, null, { timeout: 300 }).catch(() => null);

/** A notice such as "added to your basket" can lie over a control and leaves by itself. Pages mark these for screen readers. True if one was there and has gone. */
async function noticeLeft(page: Page, target: Locator) {
  const covered = () => target.evaluate((e) => {
    const { left, top, width, height } = e.getBoundingClientRect();
    const over = (e.getRootNode() as Document | ShadowRoot).elementFromPoint(left + width / 2, top + height / 2);
    return !!over && !e.contains(over) && !!over.closest('[role=status], [role=alert], [aria-live=polite], [aria-live=assertive]');
  }, null, { timeout: 300 }).catch(() => false);
  if (!(await covered())) return false;
  for (const until = Date.now() + NOTICE; Date.now() < until;) {
    await page.waitForTimeout(100);
    if (!(await covered())) return true;
  }
  return false;
}

/** Something is in the way. Make one move against it. Returns the step's own control if that turned out to be renamed. */
async function clear(page: Page, gate: Gate, wanted: string, tried: string[], there: boolean, over: string | null): Promise<Locator | null> {
  gate.revoke(true);
  const tree = await snapshot(page);
  const seen = tried.length >= PICTURE_FROM ? await picture(page, tree) : undefined;
  const move = await nextMove(wanted, tree + (await unnamed(page, tree)), tried, over, seen);
  const control = controls(tree).find((c) => c.ref === move.ref?.replace(/^\[?ref=|\]$/g, ''));
  const did = (what: string) => tried.push(`${move.in_the_way}: ${what}`);
  if (move.action === 'none') throw new ReplayStopped(`Could not ${wanted}. In the way: ${move.in_the_way}.`);
  if (move.action === 'click_target' || move.action === 'close') {
    if (!move.ref) { did('chose no control'); return null; }
    // If the script's own control is still there, whatever else gets clicked only clears the way to it.
    if (move.action === 'click_target' && !there) { did(`used "${control?.name}" instead`); return byRef(page, control?.ref ?? move.ref); }
    const error = await andSettle(page, () => clickRef(page, control?.ref ?? move.ref!, CLICK_TIMEOUT)).then(() => '', () => ', which could not be clicked');
    did(`clicked ${control?.role ?? 'element'} "${control?.name ?? move.ref}"${error}`);
  } else if (move.action === 'set') {
    if (!move.ref) { did('chose no control'); return null; }
    const target = byRef(page, control?.ref ?? move.ref);
    const error = await andSettle(page, () => (control?.role === 'combobox' && move.option ? fillField(target, move.option, CLICK_TIMEOUT) : target.click({ noWaitAfter: true, timeout: CLICK_TIMEOUT })), 50).then(() => '', () => ', which did not work');
    const now = control && /^(checkbox|radio|switch)$/.test(control.role) ? await target.isChecked({ timeout: 300 }).then((c) => (c ? ', it is now ticked' : ', it is now not ticked'), () => '') : move.option ? ` to "${move.option}"` : '';
    did(`set ${control?.role ?? 'element'} "${control?.name ?? move.ref}"${now}${error}`);
  } else if (move.action === 'press_escape') { await page.keyboard.press('Escape'); did('pressed Escape'); }
  else if (move.action === 'click_outside') { await page.mouse.click(6, 6); did('clicked outside it'); }
  else { await page.waitForTimeout(3000); did('waited 3 s'); }
  return null;
}

/**
 * Repeat a learned checkout. No model runs unless a step fails.
 * With a gate, the replay may get itself unstuck, because the gate checks the result before any money moves.
 * Without one it is a plain script: it does what it learned or it throws. Each move against an obstacle is added to `moves`.
 * `stopAtCard`: go as far as the card form and leave it empty.
 */
export async function replay(page: Page, storeUrl: string, recipe: Recipe, profile: Profile, gate?: Gate, samePageOnly = false, moves: string[] = [], stopAtCard = false) {
  /** Try a step. If it fails, get rid of one thing at a time and try again. */
  const insist = async (wanted: string, target: Target | null, act: (l: Locator | null) => Promise<unknown>, skip?: () => Promise<boolean>) => {
    const tried: string[] = [];
    let renamed: Locator | null = null;
    let waited = false;
    for (;;) {
      try { return await act(renamed ?? (target && (await locate(page, target, tried.length ? CLICK_TIMEOUT : STEP_TIMEOUT)))); } catch (e) {
        gate?.revoke();
        if (!gate || (gate.pending() && (await gate.outcome()) !== 'not_ordered')) throw e;
        if (skip && !renamed && (await locate(page, target!, 0).then(() => false, () => true)) && (await skip())) return;
        if (tried.length >= MOVES_PER_STEP) throw new ReplayStopped(`Could not ${wanted}. Tried: ${tried.join('; ')}.`);
        const there = renamed ?? (target && (await locate(page, target, 0).catch(() => null)));
        if (!waited && there && (await noticeLeft(page, there))) { waited = true; continue; }
        renamed = await clear(page, gate, wanted, tried, there !== null, there && (await inFront(there)));
        moves.push(tried.at(-1)!);
      }
    }
  };
  /** Is the store already where the next step begins? Then this step was only there to close a popup that did not come today. */
  const ready = async (next: Step | undefined) => {
    if (next?.do === 'card') return (await cardFields(page)).length > 0;
    const target = next?.do === 'click' ? next : next?.do === 'fill' ? next.fields[0]! : null;
    if (!target) return false;
    return locate(page, target, 0).then((l) => l.click({ trial: true, timeout: 300 })).then(() => true, () => false);
  };
  const run = async (step: Step, next?: Step) => {
    if (step.do === 'open') return andSettle(page, () => page.goto(new URL(step.path, storeUrl).href), 0);
    if (step.do === 'fill') return andSettle(page, async () => { for (const f of step.fields) await insist(`fill in "${f.label}"`, f, (l) => fillField(l!, 'from' in f ? DETAILS[f.from](profile) : f.value, CLICK_TIMEOUT)); }, 20);
    if (step.do === 'click') return insist(step.checked === undefined ? `click "${step.label}"` : `set "${step.label}" to ${step.checked ? 'on' : 'off'}`, step, async (l) => {
      await gate?.beforeClick(!next);
      await andSettle(page, () => (step.checked === undefined ? l!.click({ noWaitAfter: true, timeout: CLICK_TIMEOUT }) : l!.setChecked(step.checked, { noWaitAfter: true, timeout: CLICK_TIMEOUT })));
    }, () => ready(next));
    remember(page, step.fields);
    if (samePageOnly && (await pageText(page)) !== withDetails(step.pageText, profile)) throw new ReplayStopped('the payment page is not the same as last time.');
    if (gate) await insist('fill in the card form', null, async () => {
      const deadline = Date.now() + STEP_TIMEOUT;
      let fields = await cardFields(page);
      while (!complete(fields) && Date.now() < deadline) { await page.waitForTimeout(50); fields = await cardFields(page); }
      if (!complete(fields)) {
        if (!(await findCardFields(page)).found) throw new Error('no card form');
        fields = await cardFields(page);
      }
      // A popup over the form would also be read as part of the page, so it has to go first.
      await fields.find((f) => f.kind === 'number')!.locator.click({ trial: true, timeout: CLICK_TIMEOUT });
    });
    if (stopAtCard) return;
    const problems = (await gate?.check()) ?? [];
    if (problems.length) throw new ReplayStopped(problems.join(' '));
    await andSettle(page, () => fillCard(page, profile.name), RENDER);
  };
  for (const [i, step] of recipe.steps.entries()) {
    await run(step, recipe.steps[i + 1]);
    if (stopAtCard && step.do === 'card') return;
  }
}
