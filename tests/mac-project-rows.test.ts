import { describe, expect, it } from 'vitest';
import type { Plan } from '../src/core/plans/model.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { CcAgent, CcSession } from '../src/core/claude-code/model.js';
import type { Action, AppState } from '../src/core/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { clearedKey, looseAgents } from '../packages/mac/src/claude-code/subagents-model.js';
import { hasRows, planPlace, projectRows } from '../packages/mac/src/layout/project-rows.js';

describe('whether a project has an arrow to unfold it', () => {
  const ws = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, projectRoot: '/api', name: id, path: `/wt/${id}`, kind: 'chat', createdAt: 1, projectId: 'api', external: false, ...over });
  const state = (list: readonly Workspace[], over: Partial<AppState> = {}): AppState => {
    const actions: Action[] = [
      { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } },
      { type: 'projects', projects: [{ id: 'api', name: 'api', root: '/api', base: '', workspaces: list }] },
    ];
    return { ...actions.reduce<AppState>((s, a) => reduceApp(s, a), initialAppState('room')), ...over };
  };
  const api = (s: AppState): Project => s.projects[0]!;
  const ids = (list: readonly Workspace[]): string[] => list.map((w) => w.id);
  const donePlan = { plans: { plans: [{ id: 'pl', projectId: 'api', home: 'ws:home', status: 'done', shipped: { at: 2, how: 'local' }, body: { milestones: [] }, runs: {}, activity: [], createdAt: 1, updatedAt: 1, paused: false }] } } as never as Partial<AppState>;

  it('a chat, or a worktree made outside Beluga: yes; its main folder alone, or archived work: no', () => {
    const rows = (...list: Workspace[]) => {
      const s = state(list);
      return projectRows(s, api(s));
    };
    expect(hasRows(rows(ws('ask')))).toBe(true);
    expect(ids(rows(ws('hand', { kind: 'worktree', external: true })).outside)).toEqual(['hand']);
    expect(hasRows(rows(ws('main', { kind: 'main' }), ws('old', { archived: true })))).toBe(false);
  });

  it('a finished plan’s chat: only while you are in it', () => {
    const s = state([ws('home')], donePlan);
    expect(hasRows(projectRows(s, api(s)))).toBe(false);
    expect(ids(projectRows(s, api(s), { here: 'home' }).own)).toEqual(['home']);
  });

  it('a chat put off till later: yes, under Later', () => {
    const s = state([ws('ask')], { triage: { 'ws:ask': { snoozed: { at: 1, until: Date.now() + 60_000 } } } } as never as Partial<AppState>);
    const rows = projectRows(s, api(s));
    expect([ids(rows.own), ids(rows.later)]).toEqual([[], ['ask']]);
    expect(hasRows(rows)).toBe(true);
  });

  it('sub-agents its main folder started: not the ones you cleared', () => {
    const agent = (id: string): CcAgent => ({ id, description: id, type: 'general-purpose', background: true, status: 'finished', startedAt: 1, lastAt: 1, steps: 0 });
    const session: CcSession = { id: 's', title: 's', cwd: '/api', status: 'idle', lastAt: 1, steps: 0, agents: [agent('a'), agent('b')], workspaceId: 'main' };
    const [a, b] = session.agents.map((x) => clearedKey({ agent: x, session }));
    expect(looseAgents([session], 'main', [], [a!]).map((x) => x.agent.id)).toEqual(['b']);
    expect(looseAgents([session], 'main', [], [a!, b!])).toEqual([]);
  });
});

describe('where a plan’s row goes (BLG-20)', () => {
  const plan = (defaultProject: string, ...picked: string[]): Plan => ({ id: 'p', defaultProject, picked, perRepo: true, home: 'ws:h', status: 'draft', draftRev: 1, autonomy: 'gated', maxParallel: 3, testsAt: 'milestone', paused: false, runs: {}, activity: [], createdAt: 0, updatedAt: 0 });
  const groups = [
    { name: 'Calendar', projects: [{ id: 'api' }, { id: 'cal' }, { id: 'desk' }] },
    { name: 'Other', projects: [{ id: 'web' }] },
  ];

  it('a one-repo plan: under its project, even in a group', () => {
    expect(planPlace(plan('api'), groups)).toEqual({ project: 'api' });
    expect(planPlace(plan('api', 'api'), groups)).toEqual({ project: 'api' });
  });

  it('a plan across repos all in one group: under the group', () => {
    expect(planPlace(plan('cal', 'cal', 'api', 'desk'), groups)).toEqual({ group: 'Calendar' });
  });

  it('its repos in different groups, or one not in any: where its chat is', () => {
    expect(planPlace(plan('api', 'api', 'web'), groups)).toEqual({ project: 'api' });
    expect(planPlace(plan('api', 'api', 'loose'), groups)).toEqual({ project: 'api' });
    expect(planPlace(plan('api', 'api', 'cal'), [])).toEqual({ project: 'api' });
  });
});
