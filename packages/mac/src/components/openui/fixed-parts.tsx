import { useTriggerAction } from '@openuidev/react-lang';
import { type KeyboardEvent, useState } from 'react';
import { GraphBlock } from '../graph/GraphBlock.js';
import { Button, Dot, cx } from '../ui.js';
import { TextInput } from '../FormSheet.js';
import { t } from '../../i18n/index.js';
import a from '../../chat/attention.module.css';
import type { ChoiceProps, FixedRenderers, GraphEdgeProps, GraphNodeProps, MetricProps, RunStepProps } from './fixed.js';
import { View, childProps } from './nodes.js';
import o from './openui.module.css';

type Tone = 'ok' | 'warn' | 'error' | 'info' | 'muted';

const TONE: Readonly<Record<string, Tone>> = { ok: 'ok', done: 'ok', warn: 'warn', waiting: 'warn', review: 'warn', error: 'error', failed: 'error', blocked: 'error', info: 'info', active: 'info' };

const StatusDot = ({ status }: { status: string }) => <Dot tone={TONE[status] ?? 'muted'} />;

const Graph: FixedRenderers['Graph'] = ({ props }) => {
  const spec = { title: props.title, direction: props.direction ?? 'right', nodes: childProps<GraphNodeProps>(props.nodes), edges: childProps<GraphEdgeProps>(props.edges) };
  return <GraphBlock code={JSON.stringify(spec)} />;
};

const MetricTiles: FixedRenderers['MetricTiles'] = ({ props }) => <View spec={{ type: 'stats', items: childProps<MetricProps>(props.items) }} />;

const NeedsYouCard: FixedRenderers['NeedsYouCard'] = ({ props }) => {
  const send = useTriggerAction();
  const [answer, setAnswer] = useState('');
  const choices = childProps<ChoiceProps>(props.choices);
  const typed = answer.trim();

  const handleSendTyped = (): void => {
    if (!typed) return;
    void send(typed);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    handleSendTyped();
  };

  return (
    <section className={cx(a.card, a.urgent)} aria-label={props.title}>
      <div className={a.head}>
        <span className={a.title}>{props.title}</span>
      </div>
      <p className={a.detail}>{props.detail}</p>
      <div className={a.options}>
        {choices.map((choice, i) => (
          <button key={choice.label} type="button" className={a.option} data-tone={choice.tone ?? 'plain'} onClick={() => void send(choice.label)}>
            <span className={a.optionKey}>{i + 1}</span>
            <span className={a.optionText}>
              <span className={a.optionLabel}>{choice.label}</span>
              {choice.description ? <span className={a.optionDesc}>{choice.description}</span> : null}
            </span>
          </button>
        ))}
      </div>
      {props.freeText ? (
        <div className={o.freeText}>
          <TextInput value={answer} onChange={setAnswer} onKeyDown={handleKeyDown} placeholder={t('Something else…')} aria-label={t('Your own answer')} />
          <Button variant="primary" disabled={!typed} onClick={handleSendTyped}>
            {t('Send')}
          </Button>
        </div>
      ) : null}
    </section>
  );
};

const SentinelRunSummary: FixedRenderers['SentinelRunSummary'] = ({ props }) => {
  const steps = childProps<RunStepProps>(props.steps);
  return (
    <section className={o.run} aria-label={props.name}>
      <header className={o.runHead}>
        <StatusDot status={props.status} />
        <strong>{props.name}</strong>
        <span className={o.muted}>
          {props.when} · {props.duration}
        </span>
      </header>
      <p className={o.headline}>{props.headline}</p>
      <ol className={o.steps}>
        {steps.map((step, i) => (
          <li key={`${i}-${step.label}`}>
            <StatusDot status={step.status} />
            <span>{step.label}</span>
            {step.note ? <span className={o.muted}>{step.note}</span> : null}
          </li>
        ))}
      </ol>
    </section>
  );
};

export const FIXED_RENDERERS: FixedRenderers = { Graph, MetricTiles, NeedsYouCard, SentinelRunSummary };
