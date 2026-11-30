import type { NeedsYou } from './protocol.js';
import { type Prompt, promptFrom } from '../core/prompts/model.js';

/**
 * A prompt a running tool or an agent opened (BLG-153), as Needs You draws it: the phone's card and
 * the Mac's bell. The Mac's own dialog (PromptDialog) draws the same prompt from the state.
 * Browser-safe: the Mac loads it.
 */

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const CANCEL = (id: string): NeedsYou['actions'][number] => ({ label: 'Cancel', tone: 'danger', method: 'prompts.cancel', args: [id] });

/** The content, then the links the tool printed and its last lines: what the dialog shows, as text. */
const detailOf = (p: Prompt): string => {
  const links = p.links?.length ? `Links:\n${p.links.join('\n')}` : '';
  const output = p.output?.length ? `Output:\n${p.output.join('\n')}` : '';
  return clip([p.content, links, output].filter(Boolean).join('\n\n'), 64_000);
};

const answerTo = (p: Prompt, extra: Pick<NonNullable<NeedsYou['answer']>, 'text' | 'picks'> & { readonly label?: string }): NeedsYou['answer'] => ({ method: 'prompts.answer', args: [p.id, ''], slot: [1], ...extra });

function inputPart(p: Prompt): Pick<NeedsYou, 'actions' | 'answer' | 'choices' | 'freeText' | 'secret'> {
  const cancel = CANCEL(p.id);
  switch (p.input.type) {
    case 'none':
      return { actions: [{ label: 'OK', tone: 'main', method: 'prompts.answer', args: [p.id, ''] }, cancel] };
    case 'confirm':
      return {
        actions: [
          { label: 'Yes', tone: 'main', method: 'prompts.answer', args: [p.id, 'yes'] },
          { label: 'No', tone: 'plain', method: 'prompts.answer', args: [p.id, 'no'] },
          cancel,
        ],
      };
    case 'select':
      return { choices: p.input.options.map((o) => ({ label: clip(o.label, 200), ...(o.description ? { description: clip(o.description, 1000) } : {}) })), answer: answerTo(p, { text: false, picks: true, label: 'Submit' }), actions: [cancel] };
    case 'text':
      return { freeText: true, answer: answerTo(p, { text: true, picks: false, label: 'Submit' }), actions: [cancel] };
    case 'secret':
      return { freeText: true, secret: true, answer: answerTo(p, { text: true, picks: false, label: 'Submit' }), actions: [cancel] };
  }
}

export const promptItems = (prompts: readonly Prompt[] | undefined): NeedsYou[] =>
  (prompts ?? []).map((p): NeedsYou => {
    const detail = detailOf(p);
    return {
      id: `prompt:${p.id}`,
      kind: 'question',
      title: clip(p.title, 500),
      ...(detail ? { detail } : {}),
      from: clip(promptFrom(p.origin), 100),
      askedAt: p.askedAt,
      ...inputPart(p),
    };
  });
