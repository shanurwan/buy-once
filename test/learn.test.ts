import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Event } from '../src/browser.ts';
import type { Profile } from '../src/recipe.ts';
import { startModels } from './scripted-models.ts';

// What is kept from a purchase, by the events it left behind. The one model question, whether the order went through, is scripted.
const profile: Profile = { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701' };
const target = (label: string) => ({ selectors: [`text=${label}`], label });
let clock = 0;
const event = (e: Partial<Event> & { tool: string }): Event => ({ input: {}, output: 'ok', startedAt: ++clock, endedAt: ++clock, ...e });
const click = (label: string, more: Partial<Event> = {}) => event({ tool: 'browser_click', targets: [target(label)], ...more });

test('a half-filled form, a click in vain and an address with a question mark', async (t) => {
  const models = await startModels();
  t.after(() => models.close());
  process.env.ANTHROPIC_BASE_URL = models.url;
  process.env.ANTHROPIC_API_KEY = 'scripted';
  const { learn } = await import('../src/recipe.ts'); // After the address of the models is set.
  const pay = click('Pay', { output: 'Order NF-1041 confirmed' });
  const events = [
    event({ tool: 'browser_navigate', input: { url: 'http://store/' } }),
    event({ tool: 'browser_navigate', input: { url: 'http://store/cart?action=show' } }),
    event({ tool: 'browser_fill', input: { fields: [{ ref: 'e1', value: 'Sam' }, { ref: 'e2', value: 'United States' }] }, targets: [target('First name'), target('Country')], filled: 1 }),
    click('Continue', { idle: true }),
    click('I agree', { checked: true }),
    click('Red', { idle: true }), // Does nothing that shows, but it was used once, so it may matter.
    click('Continue'),
    event({ tool: 'card_enter' }),
    pay,
  ];
  // The scripted answer is found by the words in the page, and the order request falls within the last click.
  pay.startedAt = ++clock; pay.endedAt = clock + 10;
  const { steps } = await learn(events, profile, [{ at: pay.startedAt + 1, address: { host: 'store', path: '/order' }, secret: true }]);
  assert.deepEqual(steps.map((s) => (s.do === 'open' ? s.path : s.do === 'fill' ? s.fields.map((f) => f.label).join() : s.do === 'click' ? s.label : s.do)), ['/', '/cart?action=show', 'First name', 'I agree', 'Red', 'Continue', 'card', 'Pay']);
});
