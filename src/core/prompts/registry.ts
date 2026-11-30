import type { PromptService } from './service.js';

/** The prompt service for a session. */
const all = new WeakMap<object, PromptService>();

export const attachPrompts = (session: object, service: PromptService): void => void all.set(session, service);
export const promptsOf = (session: object): PromptService | undefined => all.get(session);

export function needPrompts(session: object): PromptService {
  const s = all.get(session);
  if (!s) throw new Error('Prompts need the Beluga app (its daemon).');
  return s;
}
