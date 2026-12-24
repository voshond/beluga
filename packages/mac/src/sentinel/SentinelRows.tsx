import { memo, useEffect, useState } from 'react';
import { CLAUDE_CHANGED, RUN_STATE_INFO, type RunSummary, type Sentinel, type SentinelState, type TriggerKind, lastRunOf, pausedWords } from '@beluga/core/sentinel/model.js';
import { Markdown } from '../chat/Markdown.js';
import { Icon, type IconName } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { type ActionItem, ActionsContext, ActionsDropdown } from '../components/SpecMenu.js';
import { IconButton, Tip } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { ago } from '../tasks/tasks-model.js';
import { RunPill } from './marks.js';
import { TRIGGER_ICON, doesLine, dotsOf, durationText, headlineOf, iconOf, runDuration, rowOf } from './sentinel-model.js';
import { sentinelMenu, type SentinelActions } from './use-sentinel.js';
import s from './home.module.css';

const LATEST_FIRST = 6;

/** An icon in a soft circle, tinted by what it is (`data-tone`). */
function Disc({ icon, tone, size }: { icon: IconName; tone: 'clock' | 'hand' | 'event' | 'paused'; size: number }) {
  return (
    <span className={s.disc} data-tone={tone} style={{ width: size, height: size }} aria-hidden="true">
      <Icon name={icon} size={Math.round(size * 0.5)} />
    </span>
  );
}

/** A trigger's mark: a clock for schedules, a hand for by hand, the service's mark for events. */
function TriggerDisc({ kind, paused, size }: { kind: TriggerKind; paused: boolean; size: number }) {
  const tone = paused ? 'paused' : kind === 'schedule' ? 'clock' : kind === 'manual' ? 'hand' : 'event';
  return <Disc icon={paused ? 'pause' : TRIGGER_ICON[kind]} tone={tone} size={size} />;
}

/** A sentinel's row: what it is and does above, what it found last as the main line, its recent runs as dots, when it runs next. */
type WatchRowProps = {
  readonly item: Sentinel;
  readonly state: SentinelState;
  readonly now: number;
  readonly a: SentinelActions;
  /** Its menu's own items, after the usual ones (an initiative's Unlink). */
  readonly extra?: readonly ActionItem[];
  /** A word before what it does (an initiative's "Check-in"). */
  readonly badge?: string;
};

export const WatchRow = memo(function WatchRow({ item, state, now, a, extra, badge }: WatchRowProps) {
  const row = rowOf(state, item, now);
  const dots = dotsOf(state, item.id, now);
  const menu = (): ActionItem[] => [...sentinelMenu(item, lastRunOf(state, item.id), a), ...(extra ?? [])];
  const broken = item.pausedWhy && item.pausedWhy !== CLAUDE_CHANGED;
  return (
    <ActionsContext items={menu}>
      <div
        role="row"
        tabIndex={0}
        className={s.row}
        data-paused={item.paused || undefined}
        data-sentinel={item.id}
        onClick={() => a.open(item.id)}
        onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && a.open(item.id)}
        aria-label={`${item.name}, ${row.sentence}${item.paused ? ', paused' : ''}`}
      >
        <TriggerDisc kind={item.trigger.kind} paused={item.paused} size={28} />
        <span className={s.rowMain}>
          <span className={s.rowTop}>
            <span className={s.rowName}>{item.name}</span>
            {badge ? <span className={s.rowBadge}>{badge}</span> : null}
            <span className={s.rowWhat}>
              {row.sentence} · {doesLine(item)}
            </span>
          </span>
          <span className={s.found} data-state={row.last?.state} title={row.last?.headline}>
            {broken ? <span className={s.problem}>{pausedWords(item)} · </span> : item.paused ? <span className={s.quiet}>{pausedWords(item) ?? 'Paused'} · </span> : row.trouble ? <span className={s.problem}>Can’t watch: {row.trouble} · </span> : null}
            {row.last ? (row.last.state === 'done' || row.last.state === 'skipped' ? row.last.headline : `${row.last.label}: ${row.last.headline}`) : 'Hasn’t run yet'}
          </span>
        </span>
        <span className={s.dots} aria-label={`Last ${dots.length} runs`}>
          {dots.map((d) => (
            <Tip key={d.id} label={d.label}>
              <i data-tone={RUN_STATE_INFO[d.state].tone} data-live={d.state === 'running' || undefined} />
            </Tip>
          ))}
        </span>
        <span className={s.next}>{row.last && !item.paused ? (row.next ?? (item.trigger.kind === 'manual' ? 'by hand' : 'on its event')) : item.paused ? '' : (row.next ?? '')}</span>
        <span className={s.rowMore} onClick={(e) => e.stopPropagation()}>
          <ActionsDropdown items={menu()}>
            <IconButton size="small" icon="more" label={`What to do with ${item.name}`} />
          </ActionsDropdown>
        </span>
      </div>
    </ActionsContext>
  );
});

/**
 * What came back, as messages: each sentinel's latest run, newest first, with what it left (Claude's
 * report rendered, else its one line, else that it's done and how long it took). A click opens the run.
 */
export function Latest({ latest, now, a }: { latest: ReadonlyArray<{ readonly sentinel: Sentinel; readonly run: RunSummary }>; now: number; a: SentinelActions }) {
  const [all, setAll] = useState(false);
  if (!latest.length) return null;
  const shown = all ? latest : latest.slice(0, LATEST_FIRST);
  return (
    <div className={s.latest} role="feed" aria-label="What came back">
      <div className={s.latestHead}>What came back</div>
      <div className={s.messages}>
        {shown.map(({ sentinel, run }) => (
          <Message key={run.id} sentinel={sentinel} run={run} now={now} a={a} />
        ))}
      </div>
      {latest.length > LATEST_FIRST ? (
        <button type="button" className={s.messageMore} style={{ marginTop: 8 }} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${latest.length - LATEST_FIRST} more`}
        </button>
      ) : null}
    </div>
  );
}

const Message = memo(function Message({ sentinel, run, now, a }: { sentinel: Sentinel; run: RunSummary; now: number; a: SentinelActions }) {
  const api = useApi();
  const projects = useApp((st) => st.projects);
  const project = sentinel.projectId ? projects.find((p) => p.id === sentinel.projectId) : undefined;
  const [report, setReport] = useState<string>();
  const [open, setOpen] = useState(false);
  const ended = run.state !== 'running' && run.state !== 'queued';
  useEffect(() => {
    if (!ended) return;
    let alive = true;
    api.sentinel.runGet(run.id).then(
      (r) => alive && setReport(r.report?.trim() || undefined),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [api, run.id, ended]);
  const line = headlineOf(run);
  // The report's first line is the headline: the rest is what's worth reading.
  const rest = report && report.split('\n')[0]?.replace(/^#+\s*/, '').trim() === line.trim() ? report.split('\n').slice(1).join('\n').trim() : report;
  return (
    <article className={s.message} data-state={run.state} data-run={run.id} aria-label={`${sentinel.name}: ${line}`}>
      <button type="button" className={s.messageHead} onClick={() => a.openRun(run.id)}>
        <Disc icon={iconOf(sentinel.icon)} tone={run.state === 'failed' ? 'paused' : 'clock'} size={22} />
        <strong>{sentinel.name}</strong>
        {project ? <ProjectIcon id={project.id} name={project.name} size={13} /> : <Icon name="laptop" size={12} />}
        <span className={s.messageWhen}>{ago(run.endedAt ?? run.startedAt, now)}</span>
        <span className={s.grow} />
        {run.state === 'done' ? null : <RunPill state={run.state} />}
      </button>
      <div className={s.messageLine}>{line}</div>
      {rest ? (
        <div className={s.messageBody} data-open={open || undefined}>
          <Markdown text={rest} tasks />
        </div>
      ) : run.state === 'done' && !run.headline ? (
        <div className={s.messageQuiet}>Done · {durationText(runDuration(run, now))}</div>
      ) : null}
      {rest && rest.length > 280 ? (
        <button type="button" className={s.messageMore} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </article>
  );
});
