import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Profile, Recipe } from './recipe.ts';

export const HOME = process.env.BUY_ONCE_HOME ?? `${homedir()}/.buy-once`;
const OURS = fileURLToPath(new URL('../recipes', import.meta.url));

/** Who the orders are for: profile.json in the home folder, or else a made-up shopper. */
export const shopper = (): Profile => (existsSync(`${HOME}/profile.json`) ? (JSON.parse(readFileSync(`${HOME}/profile.json`, 'utf8')) as Profile) : { email: 'sam@example.com', name: 'Sam Reed', address: '12 Hill St', city: 'Austin', state: 'TX', zip: '78701', phone: '5125550147' });
export const shipTo = (p: Profile) => `${p.name}, ${p.address}, ${p.city}, ${p.state} ${p.zip}`;

export type Known = Recipe & { store: NonNullable<Recipe['store']> };
/** The stores that can be bought from: what was learned on this computer, then the examples in this repository. */
export function stores(): Map<string, Known> {
  const found = new Map<string, Known>();
  for (const dir of [OURS, `${HOME}/recipes`]) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const recipe = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as Recipe;
      if (recipe.store) found.set(f.slice(0, -5), recipe as Known); // The benchmark's stores have a new address in every run.
    }
  }
  return found;
}
