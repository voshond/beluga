import type { PromptInput } from '@beluga/core/prompts/model.js';
import { PickList, TextInput } from '../components/FormSheet.js';
import s from './prompt-dialog.module.css';

type PromptFieldProps = {
  readonly input: PromptInput;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onChoose: (value: string) => void;
};

/** The one input a prompt asks for: a field, a masked field or a list to pick from. None and confirm have no field. */
export const PromptField = ({ input, value, onChange, onChoose }: PromptFieldProps) => {
  if (input.type === 'select') {
    const rows = input.options.map((o) => ({ value: o.label, name: o.label, ...(o.description ? { detail: o.description } : {}) }));
    return <PickList rows={rows} value={value || undefined} onChange={onChange} onChoose={onChoose} label="Choices" />;
  }
  if (input.type === 'text' || input.type === 'secret') {
    return (
      <TextInput
        type={input.type === 'secret' ? 'password' : 'text'}
        className={s.field}
        value={value}
        onChange={onChange}
        placeholder={input.placeholder ?? (input.type === 'secret' ? 'Hidden as you type' : '')}
        spellCheck={false}
        aria-label={input.type === 'secret' ? 'Secret' : 'Answer'}
        data-autofocus
      />
    );
  }
  return null;
};
