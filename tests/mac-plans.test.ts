import { describe, expect, it } from 'vitest';
import { normalizeBody } from '../src/core/plans/edit.js';
import type { Plan } from '../src/core/plans/model.js';
import { NO_BOARD } from '../src/core/board/model.js';
import { type PlanDone, planDoneOr } from '../src/shared/plan-done.js';
import { branchFlow, firstRepos, gateId, graphShape, groupId, headline, milestoneRepoNames, newPlanTitle, nextWords, planSections, planStatus, plansOf, shipAllAction, shipStep, waitingMilestones, withPrimary, withRepo } from '../packages/mac/src/plans/plans-model.js';
import type { PlanPr } from '../src/core/plans/model.js';
import { type PlanView, planView, shipRepos } from '../src/core/plans/progress.js';

/** The Plans screens' pure parts. */

const body = normalizeBody({
  title: 'P',
  goal: 'g',
  milestones: [
    { id: 'one', title: 'One', criteria: ['works'], tasks: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', blockedBy: ['a'] }, { id: 'c', title: 'C' }] },
    { id: 'two', title: 'Two', tasks: [{ id: 'd', title: 'D', blockedBy: ['b'] }, { id: 'e', title: 'E', blockedBy: ['d'] }] },
  ],
}, [], { project: 'x' });
const plan = (over: Partial<Plan> = {}): Plan => ({ id: 'p', defaultProject: 'x', perRepo: true, home: 'ws:h', status: 'draft', draft: body, draftRev: 1, autonomy: 'gated', maxParallel: 3, testsAt: 'milestone', paused: false, runs: {}, activity: [], createdAt: 0, updatedAt: 0, ...over });

describe('the plan graph’s shape', () => {
  it('a gate leads only to the milestones that wait on it (side by side ones get no line)', () => {
    const three = normalizeBody({ ...body, milestones: [...body.milestones, { id: 'three', title: 'Three', tasks: [{ id: 'f', title: 'F' }] }, { id: 'four', title: 'Four', dependsOn: ['one'], tasks: [{ id: 'g', title: 'G' }] }] });
    const next = graphShape(plan({ draft: three })).edges.filter((e) => e.kind === 'next').map((e) => `${e.from}>${e.to}`);
    expect(next).toEqual([`${gateId('one')}>${groupId('two')}`, `${gateId('one')}>${groupId('four')}`]);
  });

  it('one that waits on several gets lines only from the nearest (no line past a milestone in between)', () => {
    const fan = normalizeBody({
      ...body,
      milestones: [
        { id: 'a', title: 'A', dependsOn: [], tasks: [{ id: 'ta', title: 'TA' }] },
        { id: 'b', title: 'B', dependsOn: [], tasks: [{ id: 'tb', title: 'TB' }] },
        { id: 'c', title: 'C', dependsOn: [], tasks: [{ id: 'tc', title: 'TC' }] },
        { id: 'left', title: 'Leftovers', dependsOn: ['a', 'b'], tasks: [{ id: 'tl', title: 'TL' }] },
        { id: 'end', title: 'End', dependsOn: ['a', 'b', 'c', 'left'], tasks: [{ id: 'te', title: 'TE' }] },
      ],
    });
    const next = graphShape(plan({ draft: fan })).edges.filter((e) => e.kind === 'next').map((e) => `${e.from}>${e.to}`);
    expect(next).toEqual([`${gateId('a')}>${groupId('left')}`, `${gateId('b')}>${groupId('left')}`, `${gateId('c')}>${groupId('end')}`, `${gateId('left')}>${groupId('end')}`]);
  });
});

describe('words for a plan', () => {
  it('a project’s plans: running, then drafts, then done', () => {
    const list = plansOf({ enabled: true, style: '', plans: [plan({ id: 'd', status: 'done', updatedAt: 9 }), plan({ id: 'r', status: 'draft', updatedAt: 5 }), plan({ id: 'a', status: 'active', updatedAt: 1 }), plan({ id: 'o', defaultProject: 'other', draft: undefined })] }, 'x');
    expect(list.map((p) => p.id)).toEqual(['a', 'r', 'd']);
  });

  it('the canvas opens on the milestone that waits for you, if one does', () => {
    const running = (over: Partial<Plan>) => waitingMilestones(planView(plan({ status: 'active', body, draft: undefined, ...over }), NO_BOARD));
    const [first] = body.milestones;
    expect(running({ runs: { [first!.id]: { check: { at: 1, by: { kind: 'claude', owner: 'p-me', ownerName: 'Kay' }, verdict: 'pass', notes: '' } } } })).toEqual([first!.id]);
    expect(running({ paused: true })).toEqual([]);
    expect(waitingMilestones(planView(plan(), NO_BOARD))).toEqual([]);
  });

  it('a closed plan reads as closed, not as one to approve or resume', () => {
    const draft = planView(plan({ closedAt: 5 }), NO_BOARD);
    const paused = planView(plan({ status: 'active', body, draft: undefined, paused: true, closedAt: 5 }), NO_BOARD);
    for (const v of [draft, paused]) {
      expect(planStatus(v)).toEqual({ label: 'Closed', tone: 'muted' });
      expect(headline(v).who).toBe('beluga');
    }
  });

  it('a done plan with its PR open waits on GitHub, not on you; with nothing opened yet, Ship is yours', () => {
    const next = { kind: 'ship', branch: 'beluga/plan' } as const;
    const done = plan({ status: 'done', body, draft: undefined });
    const open = { number: 7, url: 'u', state: 'OPEN', title: 't', draft: false } as PlanPr;
    expect(planStatus({ plan: done, next: { ...next, pr: open } })).toEqual({ label: 'PR open', tone: 'info' });
    expect(planStatus({ plan: done, next })).toEqual({ label: 'Ready to ship', tone: 'accent' });
  });
  it('a project’s plans: a closed plan sits with the finished ones', () => {
    const list = plansOf({ enabled: true, style: '', plans: [plan({ id: 'd', status: 'done', updatedAt: 9 }), plan({ id: 'r', status: 'draft', updatedAt: 5 }), plan({ id: 'a', status: 'active', updatedAt: 1 }), plan({ id: 'c', status: 'active', closedAt: 4, updatedAt: 4 }), plan({ id: 'o', defaultProject: 'other', draft: undefined })] }, 'x');
    expect(list.map((p) => p.id)).toEqual(['a', 'r', 'd', 'c']);
    const sections = planSections({ enabled: true, style: '', plans: [plan({ id: 'c', status: 'active', closedAt: 4 }), plan({ id: 'a', status: 'active' })] }, 'x');
    expect(sections.now.map((p) => p.id)).toEqual(['a']);
    expect(sections.finished.map((p) => p.id)).toEqual(['c']);
  });

  it('every plan, or one repo’s with plans across repos in each of theirs: running and drafts, then finished', () => {
    const state = { enabled: true, style: '', plans: [plan({ id: 'd', status: 'done', updatedAt: 9 }), plan({ id: 'r', status: 'draft', updatedAt: 5 }), plan({ id: 'a', status: 'active', updatedAt: 1 }), plan({ id: 'o', defaultProject: 'other', draft: undefined, updatedAt: 3 }), plan({ id: 'm', defaultProject: 'other', draft: undefined, picked: ['x'], status: 'done', updatedAt: 2 })] };
    const all = planSections(state, undefined);
    expect(all.now.map((p) => p.id)).toEqual(['a', 'r', 'o']);
    expect(all.finished.map((p) => p.id)).toEqual(['d', 'm']);
    const x = planSections(state, 'x');
    expect(x.now.map((p) => p.id)).toEqual(['a', 'r']);
    expect(x.finished.map((p) => p.id)).toEqual(['d', 'm']);
  });
});

describe('shipping the plan: its pull request, conflicts with main, and where the work goes', () => {
  const pr = (over: Partial<PlanPr> = {}): PlanPr => ({ number: 7, url: 'https://github.com/x/y/pull/7', state: 'OPEN', title: 'P', draft: false, checks: 'passing', ...over });
  const active = (over: Partial<Plan> = {}): Plan => plan({ status: 'active', body, draft: undefined, branch: 'plan/p', ...over });
  const stepOf = (p: Plan, done: PlanDone = { do: 'pr' }) => shipStep(p, 'x', () => done);

  it('the last step follows the PR: open it, bring main in when it conflicts, wait on Claude, merge now or once checks pass', () => {
    expect(stepOf(active())).toEqual({ kind: 'open', again: false });
    expect(stepOf(active({ along: { x: { pr: pr({ state: 'CLOSED' }) } } }))).toEqual({ kind: 'open', again: true });
    expect(stepOf(active({ along: { x: { pr: pr({ conflicts: true }) } } }))).toEqual({ kind: 'resolve' });
    expect(stepOf(active({ along: { x: { mainMerge: { at: 1, main: 'origin/main' }, pr: pr({ conflicts: true }) } } }))).toEqual({ kind: 'catching_up', main: 'origin/main' });
    expect(stepOf(active({ along: { x: { mainMerge: { at: 1, main: 'origin/main', conflict: { at: 1, dir: '/d', files: ['a.ts'] } }, pr: pr() } } }))).toEqual({ kind: 'fixing', files: ['a.ts'] });
    expect(stepOf(active({ along: { x: { mainMerge: { at: 1, main: 'origin/main', conflict: { at: 1, dir: '/d', files: ['a.ts'], stuck: true } }, pr: pr() } } })).kind).toBe('stuck');
    expect(stepOf(active({ along: { x: { pr: pr({ draft: true }) } } })).kind).toBe('draft');
    expect(stepOf(active({ along: { x: { pr: pr({ checks: 'pending' }) } } })).kind).toBe('wait');
    expect(stepOf(active({ along: { x: { pr: pr({ review: 'REVIEW_REQUIRED' }) } } })).kind).toBe('wait');
    expect(stepOf(active({ along: { x: { pr: pr({ checks: 'pending', autoMerge: true }) } } })).kind).toBe('queued');
    expect(stepOf(active({ along: { x: { pr: pr() } } })).kind).toBe('merge');
    expect(stepOf(active({ along: { x: { pr: pr({ state: 'MERGED' }) } } })).kind).toBe('merged');
  });

  it('the last step is the project’s own (beluga.json planDone): a PR on GitHub, else merge here, or tasks to a status, or the agent', () => {
    expect(planDoneOr(undefined, true)).toEqual({ do: 'pr' });
    expect(planDoneOr(undefined, false)).toEqual({ do: 'merge' });
    expect(planDoneOr({ do: 'pr' }, false)).toEqual({ do: 'pr' });
    const merge = planDoneOr(undefined, false);
    expect(stepOf(active(), merge)).toEqual({ kind: 'local' });
    expect(stepOf(active({ along: { x: { pr: pr({ state: 'CLOSED' }) } } }), merge)).toEqual({ kind: 'local' });
    expect(stepOf(active(), { do: 'status', status: 'in_review' })).toEqual({ kind: 'status', status: 'in_review' });
    expect(stepOf(active(), { do: 'agent', prompt: 'Move the Jira epic to QA' })).toEqual({ kind: 'agent' });
    // Once it ran, it isn't offered again until something else happens on the plan.
    const ran = (kind: 'ran' | 'note'): Plan => ({ ...active(), activity: [...active().activity, { id: 'r', at: 1, by: { kind: 'beluga' }, kind, text: 'the project’s last step ran: its tasks moved to In Review' }] });
    const step = { do: 'status', status: 'in_review' } as const;
    expect(stepOf(ran('ran'), step)).toEqual({ kind: 'ran' });
    expect(stepOf(ran('note'), step).kind).toBe('status');
    // A PR it has already is still followed.
    expect(stepOf(active({ along: { x: { pr: pr() } } }), merge).kind).toBe('merge');
    const v = planView(active(), NO_BOARD);
    expect(branchFlow(v, undefined, () => merge).map((s) => s.kind)).not.toContain('pr');
    expect(branchFlow(v).map((s) => s.kind)).toContain('pr');
  });

  it('a milestone whose merge failed says why, in the headline and the flow', () => {
    const p = active({ runs: { one: { mergeFailed: { at: 1, reason: 'plan/p is checked out with uncommitted changes' } } } });
    const v = planView(p, NO_BOARD);
    expect(branchFlow(v).find((s) => s.id === 'one')).toMatchObject({ state: 'problem', detail: 'couldn’t merge: plan/p is checked out with uncommitted changes' });
  });
});

describe('shipping a plan across repos: one PR each, Merge All in order (BLG-17)', () => {
  const pr = (repo: string, number: number, over: Partial<PlanPr> = {}): PlanPr => ({ number, url: `https://github.com/bob/${repo}/pull/${number}`, state: 'OPEN', title: 'P', draft: false, checks: 'passing', ...over });
  const both = normalizeBody({ title: 'P', goal: 'g', milestones: [{ id: 'one', title: 'One', tasks: [{ id: 'a', title: 'A', project: 'cal' }] }, { id: 'two', title: 'Two', tasks: [{ id: 'b', title: 'B', project: 'api', blockedBy: ['a'] }] }] });
  /** Done, with a pull request in each repo given one, and main there for those in `merged`. */
  const across = (cal?: PlanPr, api?: PlanPr, merged: readonly string[] = [], over: Partial<Plan> = {}): Plan =>
    plan({ status: 'done', body: both, draft: undefined, branch: 'plan/p', branches: { api: 'plan/p', cal: 'plan/p' }, along: Object.fromEntries(Object.entries({ cal, api }).flatMap(([id, x]) => (x ? [[id, { pr: x, ...(merged.includes(id) ? { shipped: { at: 1, how: 'pr' as const, number: x.number } } : {}) }]] : []))), ...over });
  /** Main being merged into one repo's plan branch, stopped at a conflict. */
  const conflicted = (p: Plan, id: string, stuck = false): Plan => ({ ...p, along: { ...p.along, [id]: { ...p.along?.[id], mainMerge: { at: 1, main: 'origin/main', conflict: { at: 1, dir: '/d', files: ['x.ts'], ...(stuck ? { stuck } : {}) } } } } });
  const shipView = (p: Plan): PlanView => ({ ...planView(p, NO_BOARD), next: { kind: 'ship', branch: 'plan/p', repos: shipRepos(p) } });
  const names = (id: string): string => ({ api: 'bob-api', cal: 'calendar-api' })[id] ?? id;

  it('Open PRs until every repo has one; then a repo’s conflict, Merge All (when checks pass), merging in order', () => {
    expect(shipAllAction(across())).toEqual({ kind: 'open', repos: ['cal', 'api'], again: false });
    expect(shipAllAction(across(pr('cal', 7), pr('api', 8, { state: 'CLOSED' })))).toEqual({ kind: 'open', repos: ['api'], again: true });
    expect(shipAllAction(across(pr('cal', 7), pr('api', 8, { conflicts: true })))).toMatchObject({ kind: 'repo', projectId: 'api', action: { kind: 'resolve' } });
    expect(shipAllAction(conflicted(across(pr('cal', 7), pr('api', 8)), 'cal', true))).toMatchObject({ kind: 'repo', projectId: 'cal', action: { kind: 'stuck' } });
    expect(shipAllAction(across(pr('cal', 7, { checks: 'pending' }), pr('api', 8)))).toEqual({ kind: 'merge_all', wait: true });
    expect(shipAllAction(across(pr('cal', 7), pr('api', 8)))).toEqual({ kind: 'merge_all', wait: false });
    expect(shipAllAction(across(pr('cal', 7), pr('api', 8), [], { mergeAll: { at: 1, auto: true } }))).toEqual({ kind: 'queued' });
    expect(shipAllAction(across(pr('cal', 7, { state: 'MERGED' }), pr('api', 8, { state: 'MERGED' }), ['cal', 'api']))).toEqual({ kind: 'merged' });
    expect(headline(shipView(across(pr('cal', 7, { state: 'MERGED' }), pr('api', 8), ['cal'])), names)).toEqual({ who: 'you', text: 'Merge All: calendar-api → bob-api (1 of 2 merged)' });
  });

  it('Where the work goes lists each repo’s PR and plan branch, in merge order', () => {
    const v = shipView(conflicted(across(pr('cal', 7, { state: 'MERGED' }), pr('api', 8), ['cal']), 'api'));
    const flow = branchFlow(v, names).filter((s) => s.kind === 'pr' || s.kind === 'branch');
    expect(flow.map((s) => [s.label, s.state])).toEqual([
      ['1. calendar-api · bob/cal#7', 'done'],
      ['2. bob-api · bob/api#8', 'active'],
      ['plan/p', 'done'],
      ['plan/p', 'active'],
    ]);
    expect(flow[1]!.detail).toBe('plan/p → main · conflicts with main in x.ts: your agent is fixing it');
    expect(flow[3]!.detail).toBe('in bob-api: its milestones merge into it');
    expect(nextWords(v.next)).toMatchObject({ title: '1 of 2 pull requests merged' });
    expect(planStatus(v)).toEqual({ label: '1/2 merged', tone: 'accent' });
  });
});

describe('New Plan across several projects (BLG-19)', () => {
  it('titles: one project, two, and more than two', () => {
    expect(newPlanTitle([])).toBe('New Plan');
    expect(newPlanTitle(['whisper-api'])).toBe('Plan in whisper-api');
    expect(newPlanTitle(['whisper-api', 'calendar-api'])).toBe('Plan across whisper-api, calendar-api');
    expect(newPlanTitle(['whisper-api', 'calendar-api', 'calendar-desktop'])).toBe('Plan across whisper-api, calendar-api…');
  });
  it('starts with the projects asked for that exist, else your usual one, else the first', () => {
    expect(firstRepos(['a', 'b', 'c'], ['c', 'gone', 'a', 'c'], 'b')).toEqual(['c', 'a']);
    expect(firstRepos(['a', 'b'], [], 'b')).toEqual(['b']);
    expect(firstRepos(['a', 'b'], ['gone'], 'nope')).toEqual(['a']);
    expect(firstRepos([], [], 'b')).toEqual([]);
  });
  it('ticks and unticks, keeping the primary and at most eight', () => {
    expect(withRepo(['a'], 'b', true)).toEqual(['a', 'b']);
    expect(withRepo(['a', 'b'], 'b', true)).toEqual(['a', 'b']);
    expect(withRepo(['a', 'b'], 'b', false)).toEqual(['a']);
    expect(withRepo(['a', 'b'], 'a', false)).toEqual(['a', 'b']);
    const eight = ['1', '2', '3', '4', '5', '6', '7', '8'];
    expect(withRepo(eight, '9', true)).toEqual(eight);
  });
  it('a new primary goes first and the others stay ticked', () => {
    expect(withPrimary(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
    expect(withPrimary(['a'], 'b')).toEqual(['b', 'a']);
  });
});

describe('a milestone’s repo chip (BLG-20)', () => {
  const projects = [{ id: 'api', name: 'whisper-api' }, { id: 'cal', name: 'calendar-api' }];
  const inRepos = (...ids: string[]) => ({ tasks: [], also: ids });
  it('nothing on a one-repo plan', () => {
    expect(milestoneRepoNames(plan({ defaultProject: 'api', draft: undefined }), inRepos('api'), projects)).toEqual([]);
  });
  it('its repos by name on a plan across repos; its chat’s when it names none', () => {
    const across = plan({ defaultProject: 'api', draft: undefined, picked: ['cal'] });
    expect(milestoneRepoNames(across, inRepos(), projects)).toEqual(['whisper-api']);
    expect(milestoneRepoNames(across, inRepos('cal'), projects)).toEqual(['calendar-api']);
    expect(milestoneRepoNames(across, inRepos('api', 'cal'), projects)).toEqual(['whisper-api', 'calendar-api']);
  });
});
