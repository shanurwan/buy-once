import type { Widget } from './core.ts';
import { DEV } from './popups-dev.ts';
import { HELD_OUT } from './popups-held-out.ts';
import type { Popup } from './types.ts';

export const WIDGETS: Widget[] = [...DEV, ...HELD_OUT];
export const POPUPS: Popup[] = WIDGETS.map((w) => w.meta);
