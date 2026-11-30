import { z } from 'zod';

/**
 * A prompt (BLG-153): a dialog that asks the user one thing while a Toolbox tool or an agent runs.
 * It has a title, Markdown content and one typed input, and it answers with the value or with
 * `cancelled`. Every screen draws it from the daemon's state; the first answer wins. Browser-safe.
 */

export const PROMPT_INPUT_TYPES = ['none', 'text', 'secret', 'select', 'confirm'] as const;
export type PromptInputType = (typeof PROMPT_INPUT_TYPES)[number];

export const PromptOption = z.object({ label: z.string().trim().min(1).max(200), description: z.string().max(1000).optional() });
export type PromptOption = z.infer<typeof PromptOption>;

export const PromptInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('text'), placeholder: z.string().max(200).optional() }),
  z.object({ type: z.literal('secret'), placeholder: z.string().max(200).optional() }),
  z.object({ type: z.literal('select'), options: z.array(PromptOption).min(1).max(12) }),
  z.object({ type: z.literal('confirm') }),
]);
export type PromptInput = z.infer<typeof PromptInput>;

export const PromptSpec = z.object({
  title: z.string().trim().min(1).max(200),
  /** Markdown. */
  content: z.string().max(8000).default(''),
  input: PromptInput,
});
export type PromptSpec = z.infer<typeof PromptSpec>;

/** Who asked: a Toolbox tool's run (its terminal) or an agent's chat. */
export type PromptOrigin = { readonly kind: 'tool'; readonly termKey: string; readonly tool: string } | { readonly kind: 'agent'; readonly channel: string; readonly agent: string };

export interface Prompt extends PromptSpec {
  readonly id: string;
  readonly origin: PromptOrigin;
  readonly askedAt: number;
  /** Links found in the tool's output, newest last. */
  readonly links?: readonly string[];
  /** The last lines the tool printed, for what the content can't know (a device code). */
  readonly output?: readonly string[];
}

export type PromptAnswer = { readonly kind: 'value'; readonly value: string } | { readonly kind: 'cancelled' };

export const CONFIRM_VALUES = ['yes', 'no'] as const;

/** Whether a value answers this input: a pick is one of its options, a confirm is yes or no. */
export function answerFits(input: PromptInput, value: string): boolean {
  if (input.type === 'select') return input.options.some((o) => o.label === value);
  if (input.type === 'confirm') return (CONFIRM_VALUES as readonly string[]).includes(value);
  return true;
}

/** Who the card says asks ("Toolbox: Re-login gateway", "your Claude"). */
export const promptFrom = (origin: PromptOrigin): string => (origin.kind === 'tool' ? `Toolbox: ${origin.tool}` : origin.agent);

// ---- The output marker a tool prints

/**
 * `::beluga prompt {json}`, flat so a shell script can print it: `input` is a type ("text"), with
 * `options` for a select. `when` waits until that text shows in the output (a program that can't
 * print the marker itself, `claude auth login`).
 */
const MarkerJson = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().max(8000).optional(),
  input: z.enum(PROMPT_INPUT_TYPES).default('none'),
  options: z.array(z.union([z.string().trim().min(1).max(200), PromptOption])).max(12).optional(),
  placeholder: z.string().max(200).optional(),
  when: z.string().min(1).max(200).optional(),
});

export interface PromptMarker {
  readonly spec: PromptSpec;
  readonly when?: string;
}

const MARKER_LINE = /^::beluga\s+prompt\s+(\{.*\})\s*$/;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-B]/g;

/** Terminal output without colors, cursor moves and hyperlink wrappers (an OSC 8 link keeps its text). */
export const plainOutput = (text: string): string => text.replace(ANSI, '');

const inputOf = (m: z.infer<typeof MarkerJson>): PromptInput | string => {
  if (m.input === 'select') {
    const options = (m.options ?? []).map((o) => (typeof o === 'string' ? { label: o } : o));
    return options.length ? { type: 'select', options } : 'A select prompt needs options.';
  }
  if (m.input === 'text' || m.input === 'secret') return { type: m.input, ...(m.placeholder ? { placeholder: m.placeholder } : {}) };
  return { type: m.input };
};

/** The prompt in one line of terminal output; undefined when the line isn't a marker, an error when it's a broken one. */
export function parsePromptMarker(line: string): PromptMarker | { readonly error: string } | undefined {
  const match = MARKER_LINE.exec(plainOutput(line).trim());
  if (!match) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(match[1]!);
  } catch {
    return { error: 'The prompt marker is not valid JSON.' };
  }
  const parsed = MarkerJson.safeParse(raw);
  if (!parsed.success) return { error: `The prompt marker is not valid: ${parsed.error.issues[0]?.message ?? 'unknown field'}.` };
  const input = inputOf(parsed.data);
  if (typeof input === 'string') return { error: input };
  return { spec: { title: parsed.data.title, content: parsed.data.content ?? '', input }, ...(parsed.data.when ? { when: parsed.data.when } : {}) };
}

// ---- Links and lines in the output

const URL_RE = /https?:\/\/[^\s<>"'`]+/g;

/** The http(s) links in some output, in order, without trailing punctuation. */
export const linksIn = (text: string): string[] => [...plainOutput(text).matchAll(URL_RE)].map((m) => m[0].replace(/[).,;:\]}>]+$/, ''));

/** Up to `max` links, newest last, each once. */
export function addLinks(seen: readonly string[], found: readonly string[], max = 5): string[] {
  const next = [...seen.filter((l) => !found.includes(l)), ...found.filter((l, i) => found.indexOf(l) === i)];
  return next.slice(-max);
}

/** What the input sends to a tool's terminal: the value then Enter; a confirm as y or n. */
export function ttyAnswer(input: PromptInput, answer: PromptAnswer): string {
  if (answer.kind === 'cancelled') return '\x03';
  if (input.type === 'confirm') return `${answer.value === 'yes' ? 'y' : 'n'}\r`;
  if (input.type === 'none') return '\r';
  return `${answer.value}\r`;
}
