import type { InitiativeSentinelRole, InitiativeView } from '../../../../src/core/initiatives/model.js';
import type { RunSummary, Sentinel, SentinelState } from '../../../../src/core/sentinel/model.js';
import { latestOf } from '../sentinel/sentinel-model.js';

export const ROLE_LABEL: Readonly<Record<InitiativeSentinelRole, string>> = { 'check-in': 'Check-in', 'follow-ups': 'Follow-ups', success: 'Success', linked: 'Linked' };

export type ShownSentinel = {
  readonly sentinel: Sentinel;
  readonly role: InitiativeSentinelRole;
};

/** The initiative's sentinels that still exist, in its order: the ones it made, then the ones you linked. */
export const sentinelsOf = (item: Pick<InitiativeView, 'sentinels'>, state: Pick<SentinelState, 'items'>): ShownSentinel[] =>
  (item.sentinels ?? []).flatMap(({ id, role }) => {
    const sentinel = state.items.find((x) => x.id === id);
    return sentinel ? [{ sentinel, role }] : [];
  });

/** Each one's latest run that started, newest first, for "What came back". */
export const latestRunsOf = (shown: readonly ShownSentinel[], state: Pick<SentinelState, 'runs'>): Array<{ readonly sentinel: Sentinel; readonly run: RunSummary }> =>
  latestOf({ items: shown.map((x) => x.sentinel), runs: state.runs }, undefined);

/** The area's badge: sentinels whose latest run failed or waits on you. */
export const troubledCount = (item: Pick<InitiativeView, 'sentinels'>, state: Pick<SentinelState, 'items' | 'runs'>): number =>
  latestRunsOf(sentinelsOf(item, state), state).filter(({ run }) => run.state === 'failed' || run.state === 'needs-you').length;
