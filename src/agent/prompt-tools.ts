import { z } from 'zod';
import { PROMPT_INPUT_TYPES, type PromptAnswer, type PromptInput, PromptOption } from '../core/prompts/model.js';
import type { PromptTools } from './types.js';
import { tool, toolSuite } from './tool-kit.js';

/**
 * The prompt dialog as Claude's tool (server `beluga_prompt`, BLG-153): one question in a dialog
 * on the screen the user is at (Mac, thin client or phone), with a typed input. The same shape as
 * AskUserQuestion's cards: a short title, the question in Markdown, options with a description.
 */

export const PROMPT_TOOL = 'mcp__beluga_prompt__prompt_user';

type Args = { readonly input: (typeof PROMPT_INPUT_TYPES)[number]; readonly options?: ReadonlyArray<z.infer<typeof PromptOption>>; readonly placeholder?: string };

const inputOf = (a: Args): PromptInput | string => {
  if (a.input === 'select') return a.options?.length ? { type: 'select', options: [...a.options] } : 'A select prompt needs options.';
  if (a.input === 'text' || a.input === 'secret') return { type: a.input, ...(a.placeholder ? { placeholder: a.placeholder } : {}) };
  return { type: a.input };
};

/** What the agent reads back: the value, or that the user closed it. A secret is the agent's to use, never to repeat. */
const resultText = (input: PromptInput, answer: PromptAnswer): string => {
  if (answer.kind === 'cancelled') return 'cancelled';
  if (input.type === 'none') return 'ok';
  if (input.type === 'secret') return `${answer.value}\n\n(A secret the user typed: use it, never repeat it in chat, a file or a report.)`;
  return answer.value;
};

export function createPromptToolDefs(prompts: PromptTools) {
  return [
    tool(
      'prompt_user',
      'Ask the user one thing in a dialog on the screen they are at (Mac, thin client or phone) and wait for the answer: a value to type, a secret (masked, never logged), one option to pick, yes or no, or just OK after reading something. Returns the value ("yes"/"no" for confirm, "ok" for none) or "cancelled". Use it for input a step needs mid-task (a login code, which environment). For several questions or a plan, use AskUserQuestion.',
      {
        title: z.string().trim().min(1).max(200).describe('A short title for the dialog ("Sign in to the gateway")'),
        content: z.string().max(8000).default('').describe('The question or instructions, in Markdown (links work)'),
        input: z.enum(PROMPT_INPUT_TYPES).describe('none: OK only; text: a field; secret: a masked field; select: one of `options`; confirm: yes or no'),
        options: z.array(PromptOption).min(1).max(12).optional().describe('For select: the choices, each with an optional description'),
        placeholder: z.string().max(200).optional().describe('For text or secret: a hint in the empty field'),
      },
      async (a) => {
        const input = inputOf(a);
        if (typeof input === 'string') return { content: [{ type: 'text' as const, text: input }], isError: true };
        const answer = await prompts.ask({ title: a.title, content: a.content, input });
        return { content: [{ type: 'text' as const, text: resultText(input, answer) }] };
      },
    ),
  ];
}

export function createPromptTools(prompts: PromptTools) {
  return toolSuite({ name: 'beluga_prompt', version: '0.1.0', tools: createPromptToolDefs(prompts) });
}
