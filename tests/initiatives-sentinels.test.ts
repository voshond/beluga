import { describe, expect, it } from 'vitest';
import type { RunSummary, Sentinel } from '../src/core/sentinel/model.js';
import { latestRunsOf, sentinelsOf, troubledCount } from '../packages/mac/src/initiatives/initiative-sentinels.js';

const sentinel = (id: string): Sentinel => ({ id, name: id } as Sentinel);
const run = (id: string, sentinelId: string, state: RunSummary['state'], startedAt: number): RunSummary => ({ id, sentinelId, state, startedAt } as RunSummary);

describe('an initiative’s sentinels', () => {
  const items = [sentinel('check'), sentinel('mine'), sentinel('else')];
  const item = { sentinels: [{ id: 'check', role: 'check-in' as const }, { id: 'gone', role: 'linked' as const }, { id: 'mine', role: 'linked' as const }] };

  it('shows the ones that still exist, in its order', () => {
    expect(sentinelsOf(item, { items }).map((x) => [x.sentinel.id, x.role])).toEqual([
      ['check', 'check-in'],
      ['mine', 'linked'],
    ]);
    expect(sentinelsOf({}, { items })).toEqual([]);
  });

  it('gives each one’s latest run, newest first, and counts the ones that failed or need you', () => {
    const runs = [run('r1', 'check', 'failed', 1), run('r2', 'check', 'done', 5), run('r3', 'mine', 'needs-you', 3), run('r4', 'else', 'failed', 9), run('r5', 'mine', 'queued', 10)];
    expect(latestRunsOf(sentinelsOf(item, { items }), { runs }).map((x) => x.run.id)).toEqual(['r2', 'r3']);
    expect(troubledCount(item, { items, runs })).toBe(1);
  });
});
