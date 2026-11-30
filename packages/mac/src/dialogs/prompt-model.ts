import type { PromptInput } from '../../../../src/core/prompts/model.js';

/** The prompt dialog's words and rules (PromptDialog.tsx, BLG-153), apart from React so tests reach them. */

export const submitLabelOf = (input: PromptInput): string => {
  if (input.type === 'none') return 'OK';
  if (input.type === 'confirm') return 'Yes';
  return 'Submit';
};

/** Whether the value can go: a pick needs a choice; a text or a secret may be empty (a program decides what that means). */
export const canSubmitPrompt = (input: PromptInput, value: string): boolean => input.type !== 'select' || input.options.some((o) => o.label === value);

/** What Submit sends for this input. */
export const submitValueOf = (input: PromptInput, value: string): string => {
  if (input.type === 'none') return '';
  if (input.type === 'confirm') return 'yes';
  return value;
};
