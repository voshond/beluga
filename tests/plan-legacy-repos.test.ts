import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { boardOf } from '../src/core/board/model.js';
import { BoardWork } from '../src/core/board/work.js';
import type { PlanGit } from '../src/core/plans/plan-git.js';
import { type Plan, type PlanPr, allTasks, planBranchFor, planProjects, planPrs, planTitle } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { Project } from '../src/workspaces/types.js';

/**
 * Plans over several repos as Beluga saved them while each had a main one (`projectId`, `repos`, a
 * milestone's `repos`): written by that version itself, at work, being shipped and as a draft.
 */
const SAVED = JSON.parse(readFileSync(path.join(__dirname, 'fixtures/plans-with-main-repo.json'), 'utf8')) as { readonly plans: object; readonly board: object; readonly projects: readonly Project[] };

const tick = async (n = 20): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function opened() {
  const dir = mkdtempSync(path.join(tmpdir(), 'plans-main-repo-'));
  dirs.push(dir);
  writeFileSync(path.join(dir, 'plans.json'), JSON.stringify(SAVED.plans));
  writeFileSync(path.join(dir, 'board.json'), JSON.stringify(SAVED.board));
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: SAVED.projects });
  const log: string[] = [];
  const prs = new Map<string, PlanPr>();
  const git: PlanGit = {
    ensureBranch: async () => ({ made: false }),
    mergeInto: async (p, into, branches) => (log.push(`merge ${p} ${branches.join(' ')}`), { ok: true, branch: into }),
    inMain: async () => false,
    retire: async () => undefined,
    findPr: async (p) => prs.get(p),
    openPr: async (p, _b, title) => {
      const pr: PlanPr = { number: 20 + prs.size, url: `https://github.com/bob/${p}/pull/${20 + prs.size}`, state: 'OPEN', title, draft: false, checks: 'passing' };
      prs.set(p, pr);
      return pr;
    },
    editPrBody: async () => undefined,
    push: async () => undefined,
    mainRef: async () => 'origin/main',
    mergePr: async (p) => {
      log.push(`mergepr ${p}`);
      prs.set(p, { ...prs.get(p)!, state: 'MERGED' });
    },
    mergeLocal: async () => ({ ok: true }),
  };
  const controller = { onWorktree: () => () => undefined } as Pick<WorkspaceController, 'onWorktree'> as WorkspaceController;
  const board = new Board({ store, dir, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir, saveDelayMs: 0 });
  const work = new PlansWork({ store, plans, board: boardWork, askClaude: () => 'ask', intend: () => undefined, delayMs: 0, git });
  const now = (title: string): Plan => plans.list().find((p) => planTitle(p) === title)!;
  const issue = (title: string) => board.list().find((i) => i.title === title && i.status !== 'canceled')!;
  return { dir, plans, work, board, log, prs, now, issue, me: boardWork.myClaude() };
}

describe('a plan over several repos saved while it had a main one', () => {
  it('at work: each task is in the repo it ran in, and a milestone in two goes on in both', async () => {
    const t = opened();
    const plan = t.now('Running');
    expect(allTasks(plan.body).map((x) => [x.task.id, x.task.project])).toEqual([['schema', 'cal'], ['hook', 'api'], ['ui', 'desk']]);
    expect(planProjects(plan)).toEqual(['cal', 'api', 'desk']);
    expect(plan.body!.milestones[2]!.also).toEqual(['cal']);
    for (const p of ['api', 'cal', 'desk']) expect(planBranchFor(plan, p)).toBe('plan/running');
    const along = plan.runs.both!.agent!.along![0]!;
    expect(along).toMatchObject({ project: 'cal' });

    // It passes: what its agent did in each of the two is merged there.
    const ui = t.issue('Running ui');
    t.board.update(ui.id, { status: 'in_review' }, t.me);
    await tick();
    t.work.pass(plan.id, 'both');
    await tick(60);
    expect(t.log.filter((l) => l.startsWith('merge '))).toEqual([`merge desk ${ui.branch}`, `merge cal ${along.branch}`]);
    expect(t.now('Running').runs.both?.passedAt).toBeDefined();
    t.work.stop();
  });

  it('its tasks stay on their repos’ own boards, and so does one it gains', async () => {
    const t = opened();
    const plan = t.now('Running');
    const epics = plan.epics;
    expect(plan.board).toBeUndefined();
    t.work.edit(plan.id, [{ op: 'add_task', milestone: 'hooks', task: { title: 'Another hook', project: 'bob-desk' } }]);
    await tick();
    expect(['Running schema', 'Running hook', 'Running ui', 'Another hook'].map((x) => boardOf(t.issue(x)))).toEqual(['cal', 'api', 'desk', 'desk']);
    expect(t.now('Running').epics).toEqual(epics);
    t.work.stop();
  });

  it('being shipped: what is in main stays so, and Merge All goes on with the rest', async () => {
    const t = opened();
    const plan = t.now('Shipping');
    expect(Object.fromEntries(planPrs(plan).map(({ project, pr }) => [project, pr.state]))).toEqual({ api: 'OPEN', cal: 'MERGED', desk: 'OPEN' });
    expect(plan.shipped).toBeUndefined();
    for (const { project, pr } of planPrs(plan)) t.prs.set(project, pr);
    await t.work.mergePr(plan.id);
    expect(t.log).toEqual(['mergepr api', 'mergepr desk']);
    expect(t.now('Shipping').shipped).toMatchObject({ how: 'pr' });
    expect(['Shipping schema', 'Shipping hook', 'Shipping ui'].map((x) => t.issue(x).status)).toEqual(['done', 'done', 'done']);
    t.work.stop();
  });

  it('a draft keeps the repo it only proposed for a milestone, and can be approved', async () => {
    const t = opened();
    const draft = t.now('Draft');
    expect(allTasks(draft.draft).map((x) => [x.task.id, x.task.project])).toEqual([['a', 'cal'], ['b', 'api']]);
    const plan = t.work.approve(draft.id);
    await tick();
    expect(planProjects(plan)).toEqual(['cal', 'api']);
    t.work.stop();
  });

  it('is still written the way that version reads it', () => {
    const t = opened();
    const running = t.now('Running');
    t.plans.note(running.id, 'note', 'opened here', t.me);
    t.plans.flush();
    const { plans } = JSON.parse(readFileSync(path.join(t.dir, 'plans.json'), 'utf8')) as { plans: object[] };
    const was = (SAVED.plans as { plans: object[] }).plans;
    for (const i of [0, 1]) {
      const { projectId, repos, branch, branches, prs, shippedIn } = was[i] as Record<string, object>;
      expect(plans[i]).toMatchObject({ projectId, repos: expect.arrayContaining(repos as string[]), branch, branches, ...(prs ? { prs } : {}), ...(shippedIn ? { shippedIn } : {}) });
    }
    expect(plans[0]).toMatchObject({ body: { milestones: [{ repos: ['cal'] }, { id: 'hooks' }, { repos: ['desk', 'cal'] }] }, runs: { both: { agent: { along: [{ projectId: 'cal' }] } } } });
    t.work.stop();
  });
});
