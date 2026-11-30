import { type KeyboardEvent, type MouseEvent, useState } from 'react';
import { type Prompt, promptFrom } from '@beluga/core/prompts/model.js';
import { Markdown } from '../chat/Markdown.js';
import { FormSheet } from '../components/FormSheet.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { openExternal } from '../lib/system.js';
import { PromptField } from './PromptField.js';
import { canSubmitPrompt, submitLabelOf, submitValueOf } from './prompt-model.js';
import s from './prompt-dialog.module.css';

/**
 * A prompt a running Toolbox tool or an agent opened (BLG-153), on whichever screen you're at: this
 * window, a thin client's, or the phone (its Needs You card). The oldest one shows first; answered
 * anywhere, it closes everywhere. Return submits, Escape cancels.
 */

const errorText = (err: Error | string): string => (typeof err === 'string' ? err : err.message);

const PromptLinks = ({ links }: { readonly links: readonly string[] }) => {
  const handleOpen = (event: MouseEvent<HTMLAnchorElement>, url: string) => {
    event.preventDefault();
    void openExternal(url);
  };
  return (
    <ul className={s.links} aria-label="Links in the output">
      {links.map((url) => (
        <li key={url}>
          <a href={url} className={s.link} onClick={(e) => handleOpen(e, url)}>
            {url}
          </a>
        </li>
      ))}
    </ul>
  );
};

const PromptSheet = ({ prompt }: { readonly prompt: Prompt }) => {
  const api = useApi();
  const { client } = useBeluga();
  const [value, setValue] = useState('');
  const { input } = prompt;
  const hasField = input.type !== 'none' && input.type !== 'confirm';

  const send = (answer: string): Promise<void> => api.prompts.answer(prompt.id, answer).then(() => undefined);

  const handleSubmit = (): Promise<void | string> => send(submitValueOf(input, value)).catch((err: Error) => errorText(err));

  const handleCancel = () => {
    void api.prompts.cancel(prompt.id).catch((err: Error) => toast(client, errorText(err), 'error'));
  };

  const handleNo = () => {
    void send('no').catch((err: Error) => toast(client, errorText(err), 'error'));
  };

  const handleChoose = (label: string) => {
    void send(label).catch((err: Error) => toast(client, errorText(err), 'error'));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    event.currentTarget.closest('form')?.requestSubmit();
  };

  return (
    <FormSheet
      title={prompt.title}
      intro={promptFrom(prompt.origin)}
      icon={prompt.origin.kind === 'tool' ? 'wrench' : 'sparkles'}
      submitLabel={submitLabelOf(input)}
      canSubmit={canSubmitPrompt(input, value)}
      onSubmit={handleSubmit}
      onCancel={handleCancel}
      footer={input.type === 'confirm' ? <button type="button" className={s.no} onClick={handleNo}>No</button> : undefined}
      width={560}
    >
      <div className={s.body} onKeyDown={handleKeyDown} tabIndex={-1} data-autofocus={hasField ? undefined : true}>
        {prompt.content ? (
          <div className={s.content}>
            <Markdown text={prompt.content} />
          </div>
        ) : null}
        {prompt.links?.length ? <PromptLinks links={prompt.links} /> : null}
        {prompt.output?.length ? <pre className={s.output} aria-label="Last lines of output">{prompt.output.join('\n')}</pre> : null}
        <PromptField input={input} value={value} onChange={setValue} onChoose={handleChoose} />
      </div>
    </FormSheet>
  );
};

export const PromptDialog = () => {
  const prompt = useApp((st) => st.prompts[0]);
  if (!prompt) return null;
  return <PromptSheet key={prompt.id} prompt={prompt} />;
};
