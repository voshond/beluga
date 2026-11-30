import { randomUUID } from 'node:crypto';
import { type Store, clean } from '../store.js';
import { type Prompt, type PromptAnswer, type PromptOrigin, type PromptSpec, answerFits } from './model.js';

export interface PromptDeps {
  readonly store: Store;
  readonly now?: () => number;
}

const MAX_OPEN = 20;
const CANCELLED: PromptAnswer = { kind: 'cancelled' };

type Extra = Pick<Prompt, 'links' | 'output'>;

/** A prompt asked, and how its answer comes back. */
export interface Asked {
  readonly id: string;
  readonly answer: Promise<PromptAnswer>;
}

const cleanSpec = (spec: PromptSpec): PromptSpec => ({
  title: clean(spec.title),
  content: clean(spec.content),
  input: spec.input.type === 'select' ? { type: 'select', options: spec.input.options.map((o) => ({ label: clean(o.label), ...(o.description ? { description: clean(o.description) } : {}) })) } : spec.input,
});

/**
 * The prompts waiting for the user (BLG-153). Asking puts one in the daemon's state, where every
 * screen draws it; the first answer (or Cancel) settles it everywhere. The value itself never goes
 * into the state: a secret stays between the screen that typed it and whoever asked.
 */
export class PromptService {
  private readonly waiting = new Map<string, (answer: PromptAnswer) => void>();

  constructor(private readonly deps: PromptDeps) {}

  private get now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  ask(spec: PromptSpec, origin: PromptOrigin, extra: Extra = {}): Asked {
    const id = `prompt-${randomUUID().slice(0, 12)}`;
    if (this.waiting.size >= MAX_OPEN) return { id, answer: Promise.resolve(CANCELLED) };
    const answer = new Promise<PromptAnswer>((resolve) => this.waiting.set(id, resolve));
    this.deps.store.dispatch({ type: 'prompt_add', prompt: { ...cleanSpec(spec), id, origin, askedAt: this.now, ...extra } });
    return { id, answer };
  }

  /** New links or output lines for an open prompt. */
  update(id: string, extra: Extra): void {
    if (this.waiting.has(id)) this.deps.store.dispatch({ type: 'prompt_update', id, ...extra });
  }

  isOpen(id: string): boolean {
    return this.waiting.has(id);
  }

  /** The user's answer. Throws when the prompt is gone or the value doesn't fit its input. */
  answer(id: string, value: string): void {
    const prompt = this.deps.store.getState().prompts.find((p) => p.id === id);
    if (!prompt || !this.waiting.has(id)) throw new Error('This prompt was already answered or closed.');
    if (!answerFits(prompt.input, value)) throw new Error('That answer is not one of the choices.');
    this.settle(id, { kind: 'value', value });
  }

  cancel(id: string): void {
    this.settle(id, CANCELLED);
  }

  /** Cancel every open prompt one origin asked (a tool's run ended). */
  cancelWhere(match: (origin: PromptOrigin) => boolean): void {
    for (const p of this.deps.store.getState().prompts) if (match(p.origin)) this.cancel(p.id);
  }

  private settle(id: string, answer: PromptAnswer): void {
    const resolve = this.waiting.get(id);
    this.waiting.delete(id);
    if (this.deps.store.getState().prompts.some((p) => p.id === id)) this.deps.store.dispatch({ type: 'prompt_remove', id });
    resolve?.(answer);
  }
}
