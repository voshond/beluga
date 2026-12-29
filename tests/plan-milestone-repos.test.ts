import { describe, expect, it } from 'vitest';
import { applyOps, normalizeBody } from '../src/core/plans/edit.js';
import { type Plan, type PlanBody, diffBodies, isMultiRepo, milestoneRepos, planProjects, planRepos, shipOrder } from '../src/core/plans/model.js';
import { initialState } from '../src/core/store.js';
import { planPageView } from '../src/companion/views.js';
import type { Project } from '../src/workspaces/types.js';

const at = { project: 'p_api', repos: ['p_api', 'p_cal', 'p_desk'] };

const body = (repos?: readonly string[]): PlanBody =>
  normalizeBody(
    {
      title: 'Cross-repo feature',
      goal: 'Ship it everywhere',
      milestones: [
        { id: 'contract', title: 'API contract', ...(repos ? { repos } : {}), tasks: [{ id: 't1', title: 'Define it' }] },
        { id: 'client', title: 'Client', dependsOn: ['contract'], tasks: [{ id: 't2', title: 'Use it' }] },
      ],
    },
    [],
    at,
  );
const plan = (over: Partial<Plan>): Plan => ({ id: 'pl', defaultProject: 'p_api', perRepo: true, home: 'ws:h', status: 'draft', draftRev: 1, autonomy: 'gated', maxParallel: 3, testsAt: 'milestone', paused: false, runs: {}, activity: [], createdAt: 0, updatedAt: 0, ...over });

describe('a milestone given its repos', () => {
  it('runs its tasks in the first, and works in any other too', () => {
    const [contract, client] = body(['p_cal', ' p_cal ', 'p_desk']).milestones;
    expect(contract).toMatchObject({ also: ['p_desk'], tasks: [{ project: 'p_cal' }] });
    expect(client!.tasks[0]!.project).toBe('p_api');
    expect('also' in client!).toBe(false);
    expect('also' in body().milestones[0]!).toBe(false);
  });

  it('leaves a task that names its own project there', () => {
    const b = normalizeBody({ title: 'P', goal: '', milestones: [{ id: 'm', title: 'M', repos: ['p_cal'], tasks: [{ id: 'a', title: 'A', project: 'p_desk' }, { id: 'b', title: 'B' }] }] }, [], at);
    expect(b.milestones[0]!.tasks.map((t) => t.project)).toEqual(['p_desk', 'p_cal']);
    expect('also' in b.milestones[0]!).toBe(false);
  });

  it('update_milestone moves its tasks, keeps its other repos through a rename, and clears them', () => {
    const b = body();
    const set = applyOps(b, [{ op: 'update_milestone', id: 'client', repos: ['p_desk', 'p_cal'] }], at);
    expect(set.milestones[1]).toMatchObject({ also: ['p_cal'], tasks: [{ project: 'p_desk' }] });
    expect(applyOps(set, [{ op: 'update_milestone', id: 'client', title: 'Desktop client' }], at).milestones[1]!.also).toEqual(['p_cal']);
    expect('also' in applyOps(set, [{ op: 'update_milestone', id: 'client', repos: null }], at).milestones[1]!).toBe(false);
    expect(diffBodies(b, set)).toMatchObject({ changed: ['t2'], milestones: 1 });
  });
});

describe('a plan’s repos', () => {
  it('are its milestones’, and what another repo builds on merges first', () => {
    const p = plan({ status: 'active', body: body(['p_cal', 'p_desk']) });
    expect(planProjects(p)).toEqual(['p_cal', 'p_api', 'p_desk']);
    expect(milestoneRepos(p, p.body!.milestones[0])).toEqual(['p_cal', 'p_desk']);
    expect(shipOrder(p)).toEqual(['p_cal', 'p_desk', 'p_api']);
  });

  it('show its chat’s first, with those picked for it; one with nothing in it yet is in its chat’s', () => {
    expect(planRepos(plan({ body: body(['p_cal']), picked: ['p_desk'] }))).toEqual(['p_api', 'p_cal', 'p_desk']);
    expect(planRepos(plan({}))).toEqual(['p_api']);
    expect(isMultiRepo(plan({}))).toBe(false);
    expect(milestoneRepos(plan({}), undefined)).toEqual(['p_api']);
  });
});

describe('the phone’s plan page names the repos (BLG-20)', () => {
  const project = (id: string, name: string): Project => ({ id, name, root: `/r/${id}`, base: 'main', workspaces: [] });
  const page = (over: Partial<Plan>) => {
    const p = plan({ draft: body(['p_cal']), ...over });
    const state = { ...initialState('room'), projects: [project('p_api', 'whisper-api'), project('p_cal', 'calendar-api'), project('p_desk', 'calendar-desktop')], plans: { enabled: true, plans: [p], style: '' } };
    return planPageView(state, 'pl')!;
  };

  it('a plan across repos: its repos, its chat’s first, and each milestone’s', () => {
    const v = page({ picked: ['p_desk'] });
    expect(v.repos).toEqual(['whisper-api', 'calendar-api', 'calendar-desktop']);
    expect(v.milestones.map((m) => m.repos)).toEqual([['calendar-api'], ['whisper-api']]);
  });

  it('a one-repo plan leaves them out', () => {
    const v = page({ draft: body() });
    expect('repos' in v).toBe(false);
    expect(v.milestones.every((m) => !('repos' in m))).toBe(true);
  });
});
