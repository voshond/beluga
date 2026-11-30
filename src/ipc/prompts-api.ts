import { z } from 'zod';

/**
 * Prompts in the API (BLG-153): the dialog a running Toolbox tool or an agent opens to ask you one
 * thing. The prompts themselves are in the state (`prompts`). Browser-safe: zod only.
 */

const id = z.string().min(1).max(80);

export const PROMPTS_API = {
  // Answer a prompt: the text typed, the option picked, "yes"/"no" for a confirm, "" for OK.
  'prompts.answer': { args: z.tuple([id, z.string().max(8000)]) },
  // Close a prompt without an answer: whoever asked gets `cancelled` (a tool gets Ctrl-C).
  'prompts.cancel': { args: z.tuple([id]) },
};
