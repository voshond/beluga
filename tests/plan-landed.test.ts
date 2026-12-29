import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/board/model.js';
import type { PlanBody } from '../src/core/plans/model.js';
import { isLivePlan } from '../src/core/plans/owner.js';
import type { PlanGit } from '../src/core/plans/plan-git.js';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork, type PlansWorkDeps } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController, WorktreeEvent } from '../src/core/workspace-controller.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'worktree', extra: Partial<Workspace> = {}): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind, projectRoot: '/tmp/p', branch: `klaud/${name}`, createdAt: 0, external: false, ...extra }) as unknown as Workspace;
const project = (id: string, name: string, workspaces: Workspace[] = []): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces });
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup(opts: { dir?: string; sendOn?: PlansWorkDeps['sendOn']; combine?: PlansWorkDeps['combine']; git?: PlanGit; titlePlan?: (goal: string) => Promise<string | undefined>; workers?: 'milestone' | 'task'; forYou?: PlansWorkDeps['forYou']; cancel?: PlansWorkDeps['cancel']; rescueMs?: number; now?: () => number } = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api', [ws('main', 'api', 'bob-api', 'chat', { askOnly: true } as Partial<Workspace>)])] });
  const listeners: Array<(e: WorktreeEvent) => void> = [];
  const asked: Array<{ prompt: string; channel: string; echo: boolean; chain?: { chainId: string; hop: number } }> = [];
  const made: Array<{ name: string; base?: string; quiet?: boolean }> = [];
  const archived: string[] = [];
  let n = 0;
  const add = (w: Workspace): void => {
    store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  };
  const controller = {
    onWorktree: (l: (e: WorktreeEvent) => void) => {
      listeners.push(l);
      return () => undefined;
    },
    newWorktree: async (projectId: string, name: string, opts: { base?: string; quiet?: boolean } = {}) => {
      made.push({ name, ...opts });
      const w = ws(`w${++n}`, projectId, name);
      add(w);
      listeners.forEach((l) => l({ kind: 'created', ws: w }));
      return w;
    },
    newChat: async (projectId: string, title: string) => {
      const w = ws(`c${++n}`, projectId, title, 'chat', { askOnly: true } as Partial<Workspace>);
      add(w);
      return w;
    },
    renameChat: async (id: string, name: string) => {
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => (w.id === id ? { ...w, name } : w)) })) });
    },
    retire: async (id: string) => {
      archived.push(id);
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => (w.id === id ? { ...w, archived: true } : w)) })) });
      return true;
    },
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: (prompt, channel) => void asked.push({ prompt, channel, echo: true }) });
  const plans = new Plans({ store, dir: opts.dir ?? null });
  const intents: unknown[] = [];
  const work = new PlansWork({ store, plans, board: boardWork, controller, askClaude: (prompt, channel, echo, chain) => `ask-${asked.push({ prompt, channel, echo, ...(chain ? { chain } : {}) })}`, intend: (i) => void intents.push(i), delayMs: 0, ...(opts.sendOn ? { sendOn: opts.sendOn } : {}), ...(opts.combine ? { combine: opts.combine } : {}), ...(opts.git ? { git: opts.git } : {}), ...(opts.titlePlan ? { titlePlan: opts.titlePlan } : {}), ...(opts.workers ? { workers: opts.workers } : {}), ...(opts.forYou ? { forYou: opts.forYou } : {}), ...(opts.cancel ? { cancel: opts.cancel } : {}), ...(opts.rescueMs !== undefined ? { rescueMs: opts.rescueMs } : {}), ...(opts.now ? { now: opts.now } : {}) });
  const claude = boardWork.myClaude();
  const me = boardWork.me();
  /** Claude in a worktree finishes its run, or works. */
  const run = (channel: string, status: 'started' | 'done', id = `r-${Math.random()}`): void => store.dispatch({ type: 'agent_event', owner: 'p-me', requestId: id, requester: 'p-me', event: status, text: '', ts: Date.now(), channel });
  const worktreeEvent = (e: WorktreeEvent): void => listeners.forEach((l) => l(e));
  return { store, board, boardWork, plans, work, asked, made, archived, intents, claude, me, run, add, controller, worktreeEvent };
}

/** A git that never opens or merges anything: only what `landed` is asked. */
function fakeGit(): { git: PlanGit } {
  const git: PlanGit = {
    ensureBranch: async () => ({ made: true }),
    mergeInto: async (_p, into) => ({ ok: true, branch: into }),
    inMain: async () => false,
    retire: async () => undefined,
    findPr: async () => undefined,
    openPr: async () => {
      throw new Error('not opened here');
    },
    editPrBody: async () => undefined,
    push: async () => undefined,
    mainRef: async () => 'origin/main',
    mergePr: async () => undefined,
    mergeLocal: async () => ({ ok: true }),
  };
  return { git };
}

/** A done plan never stays in the sidebar for good: its branch merged into main by hand, gone, or its chat deleted (BLG-1383). */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' } as Actor;
const BODY = { title: 'Devices', goal: '', milestones: [{ id: 'm', title: 'M', criteria: [], tasks: [{ id: 't', title: 'T', acceptance: [], blockedBy: [], project: 'api' }] }] } as unknown as PlanBody;

function donePlan(landed: Map<string, 'main' | 'gone'>, opts: { done?: boolean } = {}) {
  const { git } = fakeGit();
  const asked: string[] = [];
  const withLanded: PlanGit = { ...git, landed: async (p, b) => (asked.push(`${p}:${b}`), landed.get(p)) };
  const t = setup({ git: withLanded });
  const plan = t.plans.create({ projectId: 'api', home: 'ws:c1' }, me);
  t.plans.approved(plan.id, BODY, me, '1 task');
  t.plans.setBranch(plan.id, 'plan/devices', true, 'api');
  if (opts.done !== false) t.plans.pass(plan.id, 'm', me);
  return { ...t, id: plan.id, asked, live: () => isLivePlan(t.plans.need(plan.id)) };
}

describe('a done plan whose branch reached main outside Beluga', () => {
  it('stays while its branch is not in main, and ships once git finds it there', async () => {
    const landed = new Map<string, 'main' | 'gone'>();
    const t = donePlan(landed);
    await t.work.pilot.pollPrs();
    expect(t.asked).toEqual(['api:plan/devices']);
    expect(t.live()).toBe(true);
    landed.set('api', 'main');
    await t.work.pilot.pollPrs();
    expect(t.plans.need(t.id).shipped).toMatchObject({ how: 'local' });
    expect(t.live()).toBe(false);
  });

  it('closes when its branch is gone from here and from origin', async () => {
    const t = donePlan(new Map([['api', 'gone']]));
    await t.work.pilot.pollPrs();
    expect(t.plans.need(t.id).shipped).toBeUndefined();
    expect(t.plans.need(t.id).closedAt).toBeDefined();
    expect(t.live()).toBe(false);
  });

  it('leaves a running plan alone', async () => {
    const t = donePlan(new Map([['api', 'main']]), { done: false });
    await t.work.pilot.pollPrs();
    expect(t.asked).toEqual([]);
    expect(t.plans.need(t.id).shipped).toBeUndefined();
  });
});

describe('a plan whose chat is deleted', () => {
  it('closes when it is done; a running one stays', () => {
    const done = donePlan(new Map());
    done.worktreeEvent({ kind: 'removed', id: 'c1' });
    expect(done.plans.need(done.id).closedAt).toBeDefined();
    expect(done.live()).toBe(false);

    const running = donePlan(new Map(), { done: false });
    running.worktreeEvent({ kind: 'removed', id: 'c1' });
    expect(running.plans.need(running.id).closedAt).toBeUndefined();
  });

  it('archiving the chat keeps the plan', () => {
    const t = donePlan(new Map());
    t.worktreeEvent({ kind: 'archived', id: 'c1' });
    expect(t.plans.need(t.id).closedAt).toBeUndefined();
  });
});
