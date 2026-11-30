import { needPrompts } from '../core/prompts/registry.js';
import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `prompts.*` method does (see prompts-api.ts, BLG-153). */

type PromptsMethod = Extract<Method, `prompts.${string}`>;
type PromptsHandlers = { readonly [M in PromptsMethod]: (s: Session, ...args: Args<M>) => unknown };

export const PROMPTS_HANDLERS: PromptsHandlers = {
  'prompts.answer': (s, id, value) => needPrompts(s).answer(id, value),
  'prompts.cancel': (s, id) => needPrompts(s).cancel(id),
};
