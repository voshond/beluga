import { describe, expect, it, vi } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { type BodyInput, PlanError, applyOps, normalizeBody } from '../src/core/plans/edit.js';
import { diffBodies, findMilestone, milestoneDeps, planBranchFor, planForHome } from '../src/core/plans/model.js';
import { boardOf, isVisiting, reposOf, showsOn } from '../src/core/board/model.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Plans } from '../src/core/plans/plans.js';
import { overlaps, planView, tidyOffer, waves } from '../src/core/plans/progress.js';
import { PlansWork, type PlansWorkDeps } from '../src/core/plans/work.js';
import type { CombineResult } from '../src/workspaces/git.js';
import type { PlanGit } from '../src/core/plans/plan-git.js';
import { waitFor } from './helpers.js';
import type { PlanPr } from '../src/core/plans/model.js';
import type { PlanDone } from '../src/shared/plan-done.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController, WorktreeEvent } from '../src/core/workspace-controller.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { isPlanOwned, planOf } from '../src/core/plans/owner.js';
import { needsYou } from '../src/companion/needs-you.js';
import { PLAN_TOOL_NAMES, createPlanToolDefs, createPlanTools, milestoneInput, notesOf, toOps, verdictOf } from '../src/agent/plan-tools.js';
import { mcpServerFor } from '../src/agent/tool-host.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { decideTool } from '../src/agent/policy.js';
import { PlanBodySchema } from '../src/core/team/protocol.js';
import { PlanOpSchema } from '../src/ipc/plans-api.js';

/** Plans: drafts that stay off the board, approving onto it, and the scheduler running them. */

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
  return { store, board, boardWork, plans, work, asked, made, archived, intents, claude, me, run, add, controller };
}

describe('a new plan’s name (KLD-28)', () => {
  const chatName = (t: ReturnType<typeof setup>, home: string): string | undefined => t.store.getState().projects.flatMap((p) => p.workspaces).find((w) => `ws:${w.id}` === home)?.name;
  const goal = 'A couple of things that we should improve because they look unfinished while Claude drafts the plan';

  it('is never your message: "New plan", then the quick model’s name, in the sidebar too', async () => {
    let name!: (title: string | undefined) => void;
    const t = setup({ titlePlan: () => new Promise((r) => (name = r)) });
    const plan = await t.work.create({ projectId: 'api', goal });
    expect(plan.draft!.title).toBe('New plan');
    expect(plan.draft!.goal).toBe(goal);
    expect(chatName(t, plan.home)).toBe('New plan');
    name('Calmer plan drafting screen');
    await tick();
    expect(t.plans.need(plan.id).draft!.title).toBe('Calmer plan drafting screen');
    expect(chatName(t, plan.home)).toBe('Calmer plan drafting screen');
  });

  it('Claude’s plan_write names it after that, and a late quick name doesn’t win', async () => {
    let name!: (title: string | undefined) => void;
    const t = setup({ titlePlan: () => new Promise((r) => (name = r)) });
    const plan = await t.work.create({ projectId: 'api', goal });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY);
    expect(t.plans.need(plan.id).draft!.title).toBe('Payments');
    expect(chatName(t, plan.home)).toBe('Payments');
    name('Too late');
    await tick();
    expect(t.plans.need(plan.id).draft!.title).toBe('Payments');
  });

  it('stays "New plan" when the model can’t name it', async () => {
    const t = setup({ titlePlan: async () => undefined });
    const plan = await t.work.create({ projectId: 'api', goal });
    await tick();
    expect(t.plans.need(plan.id).draft!.title).toBe('New plan');
  });
});

describe('the demo plan’s own conversation (KLD-53)', () => {
  it('is saved, not loaded: as after a restart, it shows once the plan page loads it', async () => {
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'projects', projects: [project('api', 'bob-api')] });
    const saved = new Map<string, readonly unknown[]>();
    const controller = {
      onWorktree: () => () => undefined,
      newChat: async (projectId: string, title: string) => ws('c1', projectId, title, 'chat'),
      manager: { saveHistory: (id: string, items: readonly unknown[]) => void saved.set(id, items) },
    } as unknown as WorkspaceController;
    const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
    const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
    const work = new PlansWork({ store, plans: new Plans({ store, dir: null }), board: boardWork, controller, git: null, askClaude: () => undefined, intend: () => undefined, delayMs: 0 });
    const home = await work.homeFor('api', 'Card checkout', (channel) => [{ id: 'a', type: 'chat', channel, from: 'p-me', name: 'Kay', text: 'Plan it', ts: 1, byAgent: false }]);
    expect(home).toBe('ws:c1');
    expect(saved.get('c1')).toEqual([expect.objectContaining({ channel: 'ws:c1', text: 'Plan it' })]);
    expect(store.getState().log.filter((l) => l.channel === home)).toEqual([]);
  });
});

const BODY: BodyInput = {
  title: 'Payments',
  goal: 'Take payments',
  milestones: [
    {
      id: 'safe',
      title: 'Safe payments',
      criteria: ['401 without a session', 'A replayed webhook charges once'],
      tasks: [
        { id: 'auth', title: 'Auth on payment routes', goal: 'Only signed-in users pay.', acceptance: ['401 without session'], touches: ['src/auth'], estimate: 3 },
        { id: 'retries', title: 'Idempotent webhooks', acceptance: '- [ ] each event once\n- [ ] backoff', touches: ['src/webhooks'], estimate: 5 },
        { id: 'receipts', title: 'Receipts once', blockedBy: ['retries'], touches: ['src/email'] },
      ],
    },
    { id: 'refunds', title: 'Refunds', criteria: ['A refund works end to end'], tasks: [{ id: 'refund-api', title: 'Refund endpoint', blockedBy: ['auth', 'retries'] }, { id: 'keys', title: 'Live keys', assignee: 'me' }] },
  ],
};

describe('writing a plan', () => {
  it('reads input kindly: ids from titles, checklists as lines', () => {
    const body = normalizeBody({ title: 'P', goal: '', milestones: [{ title: 'First step', criteria: '- [ ] works', tasks: [{ title: 'Do The Thing', acceptance: '- [ ] a\n- [x] b' }, { title: 'Do the other thing' }] }] });
    expect(body.milestones[0]!.id).toBe('first-step');
    expect(body.milestones[0]!.criteria).toEqual(['works']);
    expect(body.milestones[0]!.tasks.map((t) => t.id)).toEqual(['do-the-thing', 'do-the-other-thing']);
    // Two tasks whose titles make one id are refused, never renamed "-2" (BLG-772).
    expect(() => normalizeBody({ title: 'P', goal: '', milestones: [{ title: 'M', tasks: [{ title: 'Do The Thing' }, { title: 'Do the thing' }] }] })).toThrow(/already a task "do-the-thing": “Do The Thing”/);
    expect(body.milestones[0]!.tasks[0]!.acceptance).toEqual(['a', 'b']);
  });

  it('refuses loops, unknown blockers and blockers in a later milestone', () => {
    const loop = { title: 'P', goal: '', milestones: [{ title: 'M', tasks: [{ id: 'a', title: 'A', blockedBy: ['b'] }, { id: 'b', title: 'B', blockedBy: ['a'] }] }] };
    expect(() => normalizeBody(loop)).toThrow(/loop: a → b → a|loop/);
    expect(() => normalizeBody({ title: 'P', goal: '', milestones: [{ title: 'M', tasks: [{ id: 'a', title: 'A', blockedBy: ['zz'] }] }] })).toThrow(PlanError);
    expect(() => normalizeBody({ title: 'P', goal: '', milestones: [{ title: 'M1', tasks: [{ id: 'a', title: 'A', blockedBy: ['b'] }] }, { title: 'M2', tasks: [{ id: 'b', title: 'B' }] }] })).toThrow(/later milestone/);
  });

  it('ops change it step by step; removing a task drops it from blockers; moving takes sub-tasks along', () => {
    let body = normalizeBody(BODY);
    body = applyOps(body, [
      { op: 'add_task', milestone: 'safe', task: { id: 'sub', title: 'Sub', parent: 'auth' } },
      { op: 'remove_task', id: 'retries' },
      { op: 'update_task', id: 'auth', patch: { title: 'Auth everywhere' } },
    ]);
    const tasks = body.milestones.flatMap((m) => m.tasks);
    expect(tasks.find((t) => t.id === 'receipts')!.blockedBy).toEqual([]);
    expect(tasks.find((t) => t.id === 'refund-api')!.blockedBy).toEqual(['auth']);
    expect(tasks.find((t) => t.id === 'auth')!.title).toBe('Auth everywhere');
    body = applyOps(body, [{ op: 'move_task', id: 'auth', milestone: 'refunds', before: 'refund-api' }]);
    expect(body.milestones[1]!.tasks.map((t) => t.id)).toEqual(['auth', 'sub', 'refund-api', 'keys']);
  });

  it('has no limit on milestones, or on how many earlier ones a milestone builds on', () => {
    const milestones = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, title: `Step ${i}`, tasks: [{ id: `t${i}`, title: `Task ${i}` }] }));
    const last = { ...milestones[19]!, dependsOn: milestones.slice(0, 15).map((m) => m.id) };
    const body = normalizeBody({ title: 'Big', goal: '', milestones: [...milestones.slice(0, 19), last] });
    expect(body.milestones).toHaveLength(20);
    expect(body.milestones[19]!.dependsOn).toHaveLength(15);
    expect(PlanBodySchema.safeParse(body).success).toBe(true);
    expect(PlanOpSchema.safeParse({ op: 'update_milestone', id: 'm19', dependsOn: last.dependsOn }).success).toBe(true);
  });

  it('has no limit on tasks, in the plan or in one milestone', () => {
    const tasks = (m: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${m}-t${i}`, title: `Task ${m}.${i}` }));
    const body = normalizeBody({ title: 'Big', goal: '', milestones: [{ id: 'm0', title: 'Wide', tasks: tasks(0, 50) }, { id: 'm1', title: 'Wider', tasks: tasks(1, 50) }] });
    expect(body.milestones.flatMap((m) => m.tasks)).toHaveLength(100);
    expect(PlanBodySchema.safeParse({ ...body, milestones: [{ ...body.milestones[0]!, tasks: [...body.milestones[0]!.tasks, ...body.milestones[1]!.tasks] }] }).success).toBe(true);
    expect(PlanOpSchema.safeParse({ op: 'add_milestone', milestone: { title: 'Wide', tasks: tasks(2, 50).map(({ title }) => ({ title })) } }).success).toBe(true);
  });

  it('waves are what can run side by side', () => {
    const body = normalizeBody(BODY);
    expect(waves(body.milestones[0]!).map((w) => w.map((t) => t.id))).toEqual([['auth', 'retries'], ['receipts']]);
  });
});

describe('a plan on the board: the plan, its milestones as epics, their tasks under them (BLG-471)', () => {
  const approved = () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    const get = (id: string) => t.board.need(id);
    const byTitle = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    return { ...t, plan, get, byTitle, epics: () => t.plans.need(plan.id).epics! };
  };

  it('approving makes an epic for the plan and one per milestone under it, with each milestone’s tasks under that', () => {
    const t = approved();
    const e = t.epics();
    expect(t.get(e.plan)).toMatchObject({ title: 'Payments', origin: 'plan', status: 'todo' });
    expect(t.get(e.plan).plan).toBeUndefined();
    expect(t.get(e.milestones.safe!)).toMatchObject({ title: 'Safe payments', parent: e.plan, status: 'todo' });
    // A milestone that waits on another starts in the Backlog, like its tasks.
    expect(t.get(e.milestones.refunds!)).toMatchObject({ title: 'Refunds', parent: e.plan, status: 'backlog' });
    expect(t.get(e.milestones.refunds!).brief.context).toContain('A refund works end to end');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) expect(t.byTitle(title).parent).toBe(e.milestones.safe);
    for (const title of ['Refund endpoint', 'Live keys']) expect(t.byTitle(title).parent).toBe(e.milestones.refunds);
  });

  it('changing the plan keeps it true: a renamed milestone, a moved task, a sub-task under its own parent, a milestone taken out', () => {
    const t = approved();
    const e = t.epics();
    t.work.edit(t.plan.id, [
      { op: 'update_milestone', id: 'safe', title: 'Safe payments, everywhere' },
      { op: 'move_task', id: 'receipts', milestone: 'refunds' },
      { op: 'add_task', milestone: 'safe', task: { id: 'sub', title: 'Sub', parent: 'auth' } },
    ]);
    expect(t.get(e.milestones.safe!).title).toBe('Safe payments, everywhere');
    expect(t.byTitle('Receipts once').parent).toBe(e.milestones.refunds);
    expect(t.byTitle('Sub').parent).toBe(t.byTitle('Auth on payment routes').id);
    // The same epics: nothing made twice.
    expect(t.epics()).toEqual(e);
    t.work.edit(t.plan.id, [{ op: 'remove_milestone', id: 'refunds' }]);
    expect(t.get(e.milestones.refunds!).status).toBe('canceled');
    expect(t.epics().milestones.refunds).toBeUndefined();
  });

  it('the epics follow their tasks: under way, merged into the plan, done', () => {
    const t = approved();
    const e = t.epics();
    t.board.update(t.byTitle('Auth on payment routes').id, { status: 'in_progress' }, t.claude);
    expect(t.get(e.milestones.safe!).status).toBe('in_progress');
    expect(t.get(e.plan).status).toBe('in_progress');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(t.byTitle(title).id, { status: 'in_plan' }, t.claude);
    expect(t.get(e.milestones.safe!).status).toBe('in_plan');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(t.byTitle(title).id, { status: 'done' }, t.claude);
    expect(t.get(e.milestones.safe!).status).toBe('done');
  });

  it('a plan from before epics gets them once; deleting the plan cancels them and lets its tasks out', async () => {
    const t = approved();
    const e = t.epics();
    // As if it was approved before epics existed.
    for (const id of [...Object.values(e.milestones), e.plan]) t.board.remove(id);
    t.plans.setEpics(t.plan.id, { plan: 'gone', milestones: {} });
    const fresh = new PlansWork({ store: t.store, plans: t.plans, board: t.boardWork, askClaude: () => undefined, intend: () => undefined, delayMs: 0, git: null });
    await tick(5);
    const again = t.plans.need(t.plan.id).epics!;
    expect(again.plan).not.toBe('gone');
    expect(t.byTitle('Refund endpoint').parent).toBe(again.milestones.refunds);
    fresh.remove(t.plan.id);
    expect(t.get(again.plan).status).toBe('canceled');
    expect(t.byTitle('Refund endpoint').parent).toBeUndefined();
    fresh.stop();
  });
});

describe('a draft stays off the board until approved', () => {
  it('Claude writes the draft; the board has nothing; Approve puts it all there', () => {
    const { store, plans, work, claude } = setup();
    const plan = plans.create({ projectId: 'api', home: 'ws:main' }, claude);
    const tools = work.forRun('ws:main', 'p-me')!.tools!;
    expect(tools.write(BODY)).toContain('nothing is on the board until then');
    expect(store.getState().board.issues).toHaveLength(0);
    work.approve(plan.id);
    const issues = store.getState().board.issues;
    // Its 5 tasks, and its shape: an epic for the plan, one for each of its 2 milestones.
    expect(issues.filter((i) => i.plan)).toHaveLength(5);
    expect(issues).toHaveLength(8);
    const byTitle = (t: string) => issues.find((i) => i.title === t)!;
    // The milestone being worked on is Ready (todo); later ones wait in the Backlog.
    expect(byTitle('Auth on payment routes')).toMatchObject({ status: 'todo', origin: 'plan', estimate: 3, plan: { id: plan.id, milestone: 'safe', task: 'auth' } });
    // Claude's plan tasks are no one's (a task is for a person, BLG-278); yours are yours.
    expect(byTitle('Auth on payment routes').assignee).toBeUndefined();
    expect(byTitle('Refund endpoint').status).toBe('backlog');
    expect(byTitle('Live keys').assignee).toMatchObject({ kind: 'person', id: 'p-me' });
    expect(byTitle('Receipts once').blockedBy).toEqual([byTitle('Idempotent webhooks').id]);
    expect(byTitle('Idempotent webhooks').brief.acceptance).toBe('- [ ] each event once\n- [ ] backoff');
    expect(plans.need(plan.id)).toMatchObject({ status: 'active' });
    expect(plans.need(plan.id).draft).toBeUndefined();
  });

  it('throwing a never-approved draft away removes the plan, and the board never knew', () => {
    const { store, plans, work, claude } = setup();
    const plan = plans.create({ projectId: 'api', home: 'ws:main' }, claude);
    work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    work.discard(plan.id);
    expect(store.getState().plans.plans).toHaveLength(0);
    expect(store.getState().board.issues).toHaveLength(0);
  });

  it('changes to an approved plan are proposed; applying them adds, rewrites (ticks kept) and cancels', () => {
    const { store, board, plans, work, claude, me } = setup();
    const plan = plans.create({ projectId: 'api', home: 'ws:main' }, claude);
    const tools = work.forRun('ws:main', 'p-me')!.tools!;
    tools.write(BODY);
    work.approve(plan.id);
    const retries = store.getState().board.issues.find((i) => i.title === 'Idempotent webhooks')!;
    board.editBrief(retries.id, 'acceptance', '- [x] each event once\n- [ ] backoff', me);
    expect(tools.update([{ op: 'add_task', milestone: 'safe', task: { id: 'alerts', title: 'Alerts' } }, { op: 'remove_task', id: 'keys' }, { op: 'update_task', id: 'retries', patch: { acceptance: ['each event once', 'backoff', 'a replay test'] } }])).toContain('the user reviews the changes');
    expect(store.getState().board.issues.some((i) => i.title === 'Alerts')).toBe(false);
    const d = diffBodies(plans.need(plan.id).body, plans.need(plan.id).draft);
    expect(d).toMatchObject({ added: ['alerts'], removed: ['keys'], changed: ['retries'] });
    work.approve(plan.id);
    const after = store.getState().board.issues;
    expect(after.find((i) => i.title === 'Alerts')?.status).toBe('todo');
    expect(after.find((i) => i.title === 'Live keys')).toMatchObject({ status: 'canceled' });
    expect(after.find((i) => i.title === 'Live keys')!.plan).toBeUndefined();
    expect(board.need(retries.id).brief.acceptance).toBe('- [x] each event once\n- [ ] backoff\n- [ ] a replay test');
  });

  it('existing board tasks can be adopted by key', () => {
    const { store, board, plans, work, claude, me } = setup();
    const old = board.create({ projectId: 'api', title: 'Old task', status: 'in_progress' }, me);
    const plan = plans.create({ projectId: 'api', home: 'ws:main' }, claude);
    work.forRun('ws:main', 'p-me')!.tools!.write({ title: 'P', goal: '', milestones: [{ title: 'M', tasks: [{ title: 'Old task', issue: old.key } as never, { title: 'New' }] }] });
    work.approve(plan.id);
    expect(store.getState().board.issues.filter((i) => i.plan)).toHaveLength(2);
    expect(board.need(old.id).plan?.id).toBe(plan.id);
    expect(board.need(old.id).status).toBe('in_progress');
  });
});

describe('running a plan', () => {
  async function running(autonomy: 'step' | 'gated' | 'autopilot' = 'gated', maxParallel = 3, workers: 'milestone' | 'task' = 'milestone') {
    const t = setup({ workers });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy }, t.claude);
    t.plans.setMaxParallel(plan.id, maxParallel, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    await tick(5);
    return { ...t, plan };
  }
  const issue = (t: Awaited<ReturnType<typeof running>>, title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;

  it('gated: one Claude for the milestone, started by itself, quietly; it gets every task, the first In Progress', async () => {
    const t = await running('gated');
    expect(t.made.map((m) => m.quiet)).toEqual([true]);
    const w = issue(t, 'Auth on payment routes').worktrees.at(-1);
    expect(issue(t, 'Auth on payment routes').status).toBe('in_progress');
    expect(issue(t, 'Idempotent webhooks')).toMatchObject({ status: 'todo', worktrees: [w] });
    expect(issue(t, 'Receipts once')).toMatchObject({ status: 'todo', worktrees: [w] });
    expect(t.plans.need(t.plan.id).runs.safe?.agent).toMatchObject({ worktree: w, tasks: ['auth', 'retries', 'receipts'] });
    // “Live keys” is the user's: never handed to a Claude.
    expect(issue(t, 'Live keys').worktrees).toEqual([]);
    const v = planView(t.plans.need(t.plan.id), t.store.getState().board);
    expect(v.milestones[0]!.tasks.find((x) => x.task.id === 'receipts')).toMatchObject({ state: 'blocked', why: 'Waits on “Idempotent webhooks”' });
  });

  it('respects the plan’s limit', async () => {
    const t = await running('gated', 1);
    expect(t.made).toHaveLength(1);
  });

  it('step by step: nothing starts; you start a task', async () => {
    const t = await running('step');
    expect(t.made).toHaveLength(0);
    const v = planView(t.plans.need(t.plan.id), t.store.getState().board);
    expect(v.next.kind).toBe('start');
    expect(await t.work.startTask(t.plan.id, 'auth')).toContain('Started');
    await expect(t.work.startTask(t.plan.id, 'receipts')).rejects.toThrow(/can’t start: Waits on/);
  });

  it.each(['autopilot', 'gated', 'full'] as const)('step by step, switched to %s: the switch starts nothing; your Start does, then it runs its new way', async (to) => {
    const t = await running('step', 3, 'task');
    if (to === 'full') t.work.setFullAuto(t.plan.id, true);
    else t.work.setAutonomy(t.plan.id, to);
    await tick(5);
    await tick(5);
    expect(t.made).toHaveLength(0);
    const plan = t.plans.need(t.plan.id);
    expect(plan.held).toBe(true);
    expect(plan.activity.at(-1)?.text).toMatch(/nothing starts until the user presses Start$/);
    expect(planView(plan, t.store.getState().board).next.kind).toBe('start');
    // The plan's own agent can't start it either: that's the user's press.
    await expect(t.work.pilot.startNow(t.plan.id, 'auth', t.claude)).rejects.toThrow(/waits for the user to press Start/);
    // Start: that task, and from then on the rest starts by itself.
    expect(await t.work.startTask(t.plan.id, 'auth')).toContain('Started');
    expect(t.plans.need(t.plan.id).held).toBeUndefined();
    await tick(5);
    expect(t.made).toHaveLength(2);
    // Switching again on a running plan holds nothing.
    t.work.setAutonomy(t.plan.id, 'gated');
    expect(t.plans.need(t.plan.id).held).toBeUndefined();
  });

  it('a plan approved on Autopilot starts at once: only a switch waits for Start', async () => {
    const t = await running('autopilot');
    expect(t.made).toHaveLength(1);
    expect(t.plans.need(t.plan.id).held).toBeUndefined();
  });

  it('a worktree per task (workers: task): what’s ready starts by itself, never a blocked task', async () => {
    const t = await running('gated', 3, 'task');
    expect(t.made.map((m) => m.quiet)).toEqual([true, true]);
    expect(issue(t, 'Auth on payment routes').status).toBe('in_progress');
    expect(issue(t, 'Idempotent webhooks').status).toBe('in_progress');
    expect(issue(t, 'Receipts once').status).toBe('todo');
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).milestones[0]!.tasks.find((x) => x.task.id === 'receipts')).toMatchObject({ state: 'blocked' });
  });

  it('a task in review lets what builds on it start from its branch (workers: task)', async () => {
    const t = await running('gated', 3, 'task');
    const retries = issue(t, 'Idempotent webhooks');
    t.board.update(retries.id, { status: 'in_review' }, t.claude);
    await tick(5);
    expect(t.made.at(-1)).toMatchObject({ base: retries.branch, quiet: true });
    expect(issue(t, 'Receipts once').status).toBe('in_progress');
  });

  it('finished tasks: a checker of its own checks the criteria; gated waits for you; passing opens the next milestone', async () => {
    const t = await running('gated');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(issue(t, title).id, { status: 'done' }, t.me);
    await tick(5);
    t.board.update(issue(t, 'Receipts once').id, { status: 'in_review' }, t.claude);
    await tick(5);
    // Not the head Claude's conversation: one made for this milestone's check, folded into the plan.
    const checker = t.plans.need(t.plan.id).runs.safe?.checker;
    expect(checker).toBeDefined();
    expect(t.asked.some((a) => a.channel === 'ws:main' && a.prompt.includes('Check its pass criteria'))).toBe(false);
    const check = t.asked.find((a) => a.channel === `ws:${checker}` && a.prompt.includes('Check its pass criteria'));
    expect(check?.echo).toBe(false);
    expect(check?.prompt).toContain('401 without a session');
    expect(check?.prompt).toContain('You are the checker of milestone');
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).current?.state).toBe('checking');
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).next.kind).toBe('checking');
    // The checker reads the plan and records its verdict: nothing else.
    const run = t.work.forRun(`ws:${checker}`, 'p-me')!;
    expect(run.checker).toBe(true);
    expect(run.tools!.only).toEqual(['plan_get', 'plan_gate']);
    expect(createPlanToolDefs(run.tools!).map((d) => d.name)).toEqual(['plan_get', 'plan_gate']);
    expect(() => run.tools!.update([], 'no')).toThrow(/only plan_get and plan_gate/);
    expect(() => run.tools!.gate('refunds', 'pass', 'x')).toThrow(/only/);
    run.tools!.gate('safe', 'pass', '1 ✓ 2 ✓');
    await tick(5);
    const v = planView(t.plans.need(t.plan.id), t.store.getState().board);
    expect(v.current?.milestone.id).toBe('safe');
    expect(v.next.kind).toBe('pass');
    t.work.pass(t.plan.id, 'safe');
    await tick(5);
    // Its checker is done: archived.
    expect(t.archived).toEqual([checker]);
    expect(issue(t, 'Refund endpoint').status).toBe('in_progress');
    // "Live keys" is yours: it waits for you.
    expect(issue(t, 'Live keys').status).toBe('todo');
  });

  it('a closed plan starts no task and asks no check (BLG-414)', async () => {
    const t = await running('autopilot', 3, 'task');
    const started = t.made.length;
    t.plans.close(t.plan.id, t.me);
    for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(issue(t, title).id, { status: 'done' }, t.me);
    await tick(5);
    t.work.pilot.tick();
    await tick(5);
    // Receipts was waiting on them: it stays where it was.
    expect(t.made).toHaveLength(started);
    expect(issue(t, 'Receipts once').status).toBe('todo');
    t.board.update(issue(t, 'Receipts once').id, { status: 'done' }, t.me);
    await tick(5);
    t.work.pilot.tick();
    await tick(5);
    expect(t.plans.need(t.plan.id).runs.safe?.checkAsked).toBeUndefined();
    expect(t.asked.some((a) => a.prompt.includes('Check its pass criteria'))).toBe(false);
    await expect(t.work.startTask(t.plan.id, 'receipts')).rejects.toThrow(/closed/);
  });

  it('the head Claude’s conversation stays free: a failed check reaches it with the notes, to add the fix tasks', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'in_review' }, t.claude);
    await tick(5);
    const checker = t.plans.need(t.plan.id).runs.safe!.checker!;
    expect(t.store.getState().log.some((l) => l.channel === 'ws:main' && l.type === 'system' && /a Claude of its own is checking/.test(l.text))).toBe(true);
    // Folded into the plan, like its home and its worktrees.
    expect(planOf(t.store.getState(), checker)?.id).toBe(t.plan.id);
    const said = t.work.forRun(`ws:${checker}`, 'p-me')!.tools!.gate('safe', 'fail', '2. ✗ Retries aren’t idempotent. Fix: key webhook writes by event id.');
    expect(said).toMatch(/adds the fix tasks/);
    const head = t.asked.filter((a) => a.channel === 'ws:main').at(-1)!;
    expect(head.prompt).toContain('The checker of milestone “Safe payments” failed it');
    expect(head.prompt).toContain('key webhook writes by event id');
    expect(head.prompt).toMatch(/Don't stop to ask the user/);
  });

  it('a check that ends without a verdict is asked once more, then left to you (Autopilot never waits silently)', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'in_review' }, t.claude);
    await tick(5);
    const channel = `ws:${t.plans.need(t.plan.id).runs.safe!.checker!}`;
    const first = t.asked.findIndex((a) => a.channel === channel);
    t.run(channel, 'started', `ask-${first + 1}`);
    t.run(channel, 'done', `ask-${first + 1}`);
    await tick(5);
    const nudge = t.asked.findIndex((a) => a.channel === channel && a.prompt.includes('ended without a verdict'));
    expect(nudge).toBeGreaterThan(first);
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).current?.state).toBe('checking');
    t.run(channel, 'started', `ask-${nudge + 1}`);
    t.run(channel, 'done', `ask-${nudge + 1}`);
    await tick(5);
    // Not asked a third time: the plan says so.
    expect(t.asked.filter((a) => a.channel === channel && a.prompt.includes('ended without a verdict'))).toHaveLength(1);
    expect(t.plans.need(t.plan.id).activity.at(-1)?.text).toMatch(/ended twice without a verdict/);
  });

  it('Autopilot: a check cut off when Beluga stopped (a restart) goes on from where it was', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'in_review' }, t.claude);
    await vi.waitFor(() => expect(t.plans.need(t.plan.id).runs.safe?.checker).toBeDefined());
    const channel = `ws:${t.plans.need(t.plan.id).runs.safe!.checker!}`;
    await vi.waitFor(() => expect(t.asked.some((a) => a.channel === channel)).toBe(true));
    const first = t.asked.findIndex((a) => a.channel === channel);
    t.run(channel, 'started', `ask-${first + 1}`);
    t.store.dispatch({ type: 'runs_interrupted', owner: 'p-me' });
    t.work.pilot.tick();
    await vi.waitFor(() => expect(t.asked.filter((a) => a.channel === channel && a.prompt.includes('Beluga stopped while you were checking milestone “Safe payments”'))).toHaveLength(1));
    expect(t.plans.need(t.plan.id).activity.some((a) => a.text.includes('was cut off when Beluga stopped: it goes on'))).toBe(true);
  });

  it.each(['step', 'gated', 'autopilot'] as const)('%s: while the head Claude checks, the plan waits on Claude; it’s yours to pass only once the check is back (KLD-22)', async (autonomy) => {
    const t = await running(autonomy);
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'in_review' }, t.claude);
    await tick(5);
    await tick(5);
    const view = () => planView(t.plans.need(t.plan.id), t.store.getState().board);
    expect(view().next).toMatchObject({ kind: 'checking', milestone: { milestone: { id: 'safe' } } });
    t.work.forRun('ws:main', 'p-me')!.tools!.gate('safe', 'pass', '1 ✓ 2 ✓');
    await tick(5);
    if (autonomy === 'autopilot') expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    else expect(view().next).toMatchObject({ kind: 'pass', milestone: { milestone: { id: 'safe' } } });
  });

  it('autopilot: a pass that fails for a real reason is said in the plan’s activity, once (still working: not)', async () => {
    const t = await running('autopilot');
    const pass = vi.spyOn(t.work.pilot, 'pass').mockImplementation(() => {
      throw new Error('the plan file couldn’t be written');
    });
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'done' }, t.me);
    await tick(5);
    await tick(5);
    t.work.forRun('ws:main', 'p-me')!.tools!.gate('safe', 'pass', 'all good');
    await tick(5);
    await tick(5);
    expect(pass).toHaveBeenCalled();
    const problems = () => t.plans.need(t.plan.id).activity.filter((a) => a.kind === 'problem' && a.text.includes('couldn’t pass the milestone on Autopilot'));
    expect(problems()).toHaveLength(1);
    expect(problems()[0]!.text).toContain('the plan file couldn’t be written');
    pass.mockRestore();
  });

  it('autopilot: a passing check moves on by itself; a failing one stops there', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'done' }, t.me);
    await tick(5);
    await tick(5);
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    tools.gate('safe', 'fail', 'replay sends two receipts');
    await tick(5);
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).next.kind).toBe('failed');
    // The milestone's Claude did its turn.
    const w = t.plans.need(t.plan.id).runs.safe!.agent!.worktree;
    t.run(`ws:${w}`, 'started', 'm-1');
    t.run(`ws:${w}`, 'done', 'm-1');
    // Claude adds a fix task: on autopilot it applies at once, and goes to the milestone's Claude.
    expect(tools.update([{ op: 'add_task', milestone: 'safe', task: { id: 'fix', title: 'Fix double receipts' } }])).toContain('Applied at once');
    await tick(5);
    expect(issue(t, 'Fix double receipts').worktrees).toEqual([w]);
    expect(t.made).toHaveLength(1);
    const sent = t.asked.filter((a) => a.channel === `ws:${w}`).at(-1)!;
    expect(sent.prompt).toContain('More tasks for “Safe payments”');
    expect(sent.prompt).toContain(`${issue(t, 'Fix double receipts').key} “Fix double receipts”`);
    t.board.update(issue(t, 'Fix double receipts').id, { status: 'done' }, t.me);
    await tick(5);
    await tick(5);
    expect(t.asked.filter((a) => a.prompt.includes('Check its pass criteria'))).toHaveLength(2);
    tools.gate('safe', 'pass', 'all good');
    await tick(5);
    await tick(5);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    expect(issue(t, 'Refund endpoint').status).toBe('in_progress');
  });

  it('a task’s worktree knows the plan, its milestone and what runs beside it (workers: task)', async () => {
    const t = await running('gated', 3, 'task');
    const auth = issue(t, 'Auth on payment routes');
    const brief = t.boardWork.forRun(`ws:${auth.worktrees.at(-1)}`, 'p-me')!.brief!;
    expect(brief).toContain('part of the plan “Payments”, milestone 1 “Safe payments”');
    expect(brief).toContain('“Idempotent webhooks” (touches src/webhooks)');
    expect(brief).toContain('status in_review');
  });

  it('paused: nothing starts', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.plans.setPaused(plan.id, true, t.me);
    t.work.approve(plan.id);
    await tick(5);
    expect(t.made).toHaveLength(0);
    expect(planView(t.plans.need(plan.id), t.store.getState().board).next.kind).toBe('resume');
  });

  it('plan_gate takes what a Codex checker sends over MCP, and names the field it can’t take (BLG-1029)', async () => {
    const t = await running('gated');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(issue(t, title).id, { status: 'done' }, t.me);
    await tick(5);
    t.board.update(issue(t, 'Receipts once').id, { status: 'in_review' }, t.claude);
    await tick(5);
    const checker = t.plans.need(t.plan.id).runs.safe!.checker!;
    // Over MCP, as a Codex run reaches Beluga's tools (ToolHost), with the same schemas and validation.
    const server = mcpServerFor(createPlanTools(t.work.forRun(`ws:${checker}`, 'p-me')!.tools!), async () => undefined);
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    await server.connect(theirs);
    const client = new Client({ name: 'codex', version: '0' });
    await client.connect(ours);
    const gate = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: 'plan_gate', arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
      return { text: r.content.map((c) => c.text).join('\n'), failed: r.isError === true };
    };
    // A value it can't read: refused, naming the field.
    const bad = await gate({ milestone: 'safe', verdict: 'maybe', notes: 'x' });
    expect(bad.failed).toBe(true);
    expect(bad.text).toMatch(/at verdict/);
    const wrong = await gate({ milestone: 'refunds', verdict: 'pass', notes: 'x' });
    expect(wrong).toMatchObject({ failed: true });
    expect(wrong.text).toMatch(/^milestone: you check “Safe payments” only: call plan_gate again with milestone "safe"/);
    // What Codex checkers send: the milestone as the brief writes it, the verdict in capitals, notes per criterion, long.
    const codex = await gate({
      milestone: '“Safe payments” [id safe]',
      verdict: 'PASS',
      notes: [
        { criterion: '401 without a session', result: 'pass', evidence: `curl without a cookie returns 401. ${'Checked every route. '.repeat(500)}` },
        { criterion: 'A replayed webhook charges once', result: 'pass' },
      ],
    });
    expect(codex).toMatchObject({ failed: false });
    expect(codex.text).toMatch(/^Recorded/);
    const check = t.plans.need(t.plan.id).runs.safe!.check!;
    expect(check.verdict).toBe('pass');
    expect(check.notes.startsWith('- 401 without a session: pass: curl without a cookie returns 401.')).toBe(true);
    expect(check.notes.length).toBeLessThanOrEqual(8000);
    await client.close();
  });

  it('a gate’s verdict, notes and milestone, read the ways agents write them (BLG-1029)', () => {
    expect(['pass', 'PASS', 'Passed.', 'ok', true].map(verdictOf)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass']);
    expect(['fail', 'FAILED', 'no', false].map(verdictOf)).toEqual(['fail', 'fail', 'fail', 'fail']);
    expect(verdictOf('maybe')).toBe('maybe');
    expect(notesOf({ '401 without a session': 'ok', 'Replays once': { result: 'fail', why: 'charges twice' } })).toBe('- 401 without a session: ok\n- Replays once: fail: charges twice');
    expect(notesOf(['a', 'b'])).toBe('- a\n- b');
    const ms = [{ id: 'auth', title: 'Auth' }, { id: 'auth-api', title: 'Auth API' }, { id: 'refunds', title: 'Refunds' }];
    for (const said of ['auth-api', 'AUTH-API', 'Auth API', '[id auth-api]', 'auth-api: Auth API', 'Milestone: Auth API', '“Auth API”']) expect(findMilestone(ms, said)?.id, said).toBe('auth-api');
    expect(findMilestone(ms, 'auth')?.id).toBe('auth');
    // Two milestones named: none rather than a guess.
    expect(findMilestone(ms, 'auth-api and refunds')).toBeUndefined();
    expect(findMilestone(ms, 'payments')).toBeUndefined();
  });

  it('plan_start_task: a task already started, waiting on others or over the limit is said, not refused (BLG-1029)', async () => {
    const t = await running('gated', 3, 'task');
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    const states = () => Object.fromEntries(planView(t.plans.need(t.plan.id), t.store.getState().board).milestones.flatMap((m) => m.tasks.map((x) => [x.task.id, x.state])));
    // Beluga started the ready ones by itself.
    expect(states()).toMatchObject({ auth: 'idle', retries: 'idle', receipts: 'blocked', 'refund-api': 'later' });
    const made = t.made.length;
    for (const id of ['auth', 'receipts', 'refund-api']) {
      const said = await tools.start(id);
      expect(said, id).toContain('Don’t call plan_start_task for it again');
    }
    expect(await tools.start('auth')).toMatch(/already started \(stopped without finishing \(Beluga wakes it once\)\): nothing to do/);
    expect(await tools.start('receipts')).toMatch(/can’t start yet: .*Beluga starts it by itself/);
    expect(await tools.start('refund-api')).toMatch(/can’t start yet: .*Beluga starts it by itself/);
    // Nothing was started twice.
    expect(t.made).toHaveLength(made);
    // Finished: nothing to start.
    t.board.update(issue(t, 'Auth on payment routes').id, { status: 'done' }, t.me);
    await tick(5);
    expect(await tools.start('auth')).toMatch(/is done: nothing to start/);
    // The user's task is said like any other; only one that isn't there is refused.
    expect(await tools.start('keys')).toMatch(/can’t start yet: .*Don’t call plan_start_task/);
    await expect(tools.start('nope')).rejects.toThrow(/no task "nope" in this plan \(its tasks: auth, retries/);
  });

  it('plan_start_task over the plan’s limit: Beluga starts it when one finishes (BLG-1029)', async () => {
    const t = await running('gated', 1, 'task');
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    const retries = planView(t.plans.need(t.plan.id), t.store.getState().board).milestones[0]!.tasks.find((x) => x.task.id === 'retries')!;
    expect(retries.state).toBe('ready');
    expect(await tools.start('retries')).toMatch(/^Not started yet: 1 tasks are already running \(the plan’s limit\)\. Beluga starts it by itself when one finishes/);
  });

  it('warns about parallel tasks touching the same files', () => {
    const body = normalizeBody({ title: 'P', goal: '', milestones: [{ title: 'M', tasks: [{ id: 'a', title: 'A', touches: ['src/api'] }, { id: 'b', title: 'B', touches: ['src/api/x.ts'] }] }] });
    const fake = { active: body.milestones[0]!.tasks.map((task) => ({ task })) } as never;
    expect(overlaps(fake)).toHaveLength(1);
  });
});

describe('making a plan', () => {
  it('New Plan opens a conversation in the main folder, goes to the plan’s page, and asks Claude', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Add refunds to the admin' });
    expect(plan.home).toMatch(/^ws:c\d+$/);
    expect(t.intents).toEqual([{ type: 'navigate', view: { kind: 'plan', id: plan.id } }]);
    expect(t.asked).toEqual([{ prompt: 'Add refunds to the admin', channel: plan.home, echo: true }]);
    expect(t.work.forRun(plan.home, 'p-me')!.brief).toContain('a new plan, a draft only you and the user see');
  });

  it('or plans in the conversation you’re in; a friend’s run gets no plan', () => {
    const t = setup();
    const plan = t.work.here('ws:main');
    expect(planForHome(t.store.getState().plans, 'ws:main')?.id).toBe(plan.id);
    expect(t.work.here('ws:main').id).toBe(plan.id);
    expect(t.work.forRun('ws:main', 'p-bob')).toBeUndefined();
  });

  it('a closed plan stays; here() makes a new draft in the same conversation (BLG-414)', () => {
    const t = setup();
    const old = t.work.here('ws:main');
    t.plans.close(old.id, t.me);
    const next = t.work.here('ws:main');
    expect(next.id).not.toBe(old.id);
    expect(next).toMatchObject({ status: 'draft', home: 'ws:main' });
    expect(t.plans.need(old.id).closedAt).toBeDefined();
  });

  it('a closed draft can’t be approved: nothing of it reaches the board', () => {
    const t = setup();
    const plan = t.work.here('ws:main');
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.plans.close(plan.id, t.me);
    expect(() => t.work.approve(plan.id)).toThrow(/closed/);
    expect(t.store.getState().board.issues).toEqual([]);
  });

  it('your planning style goes into Claude’s instructions', () => {
    const t = setup();
    t.work.setStyle('Always end with a docs milestone.');
    t.work.here('ws:main');
    expect(t.work.forRun('ws:main', 'p-me')!.brief).toContain('Always end with a docs milestone.');
  });

  it('the plan tools are all allowed, under their own server', () => {
    const t = setup();
    t.work.here('ws:main');
    const defs = createPlanToolDefs(t.work.forRun('ws:main', 'p-me')!.tools!);
    // The plan's conversation has all but a milestone Claude's own two (BLG-6, BLG-7), and plan_review, the draft's reviewer's alone (BLG-772).
    const worker = ['plan_ask', 'plan_handback'].map((n) => `mcp__beluga_plan__${n}`);
    expect(defs.map((d) => `mcp__beluga_plan__${d.name}`)).toEqual(PLAN_TOOL_NAMES.filter((n) => !worker.includes(n) && !n.endsWith('plan_review')));
    for (const name of PLAN_TOOL_NAMES) expect(decideTool(name, {}, { cwd: '/tmp', roots: [], autoEdit: false, askOnly: true })).toBe('allow');
  });
});

describe('review fixes', () => {
  it('re-approving keeps what was changed on the board: briefs, canceled tasks', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'step' }, t.claude);
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    tools.write(BODY);
    t.work.approve(plan.id);
    const auth = t.store.getState().board.issues.find((i) => i.title === 'Auth on payment routes')!;
    const retries = t.store.getState().board.issues.find((i) => i.title === 'Idempotent webhooks')!;
    t.board.editBrief(auth.id, 'goal', 'Rewritten on the board.', t.me);
    t.board.update(retries.id, { status: 'canceled' }, t.me);
    tools.update([{ op: 'add_task', milestone: 'refunds', task: { id: 'docs', title: 'Docs' } }]);
    t.work.approve(plan.id);
    expect(t.board.need(auth.id).brief.goal).toBe('Rewritten on the board.');
    expect(t.board.need(retries.id).status).toBe('canceled');
  });

  it('an approval that fails partway keeps what it made: trying again makes nothing twice', () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    const relate = t.board.relate.bind(t.board);
    let fail = true;
    t.board.relate = ((...a: Parameters<typeof relate>) => {
      if (fail) throw new Error('disk full');
      return relate(...a);
    }) as typeof relate;
    expect(() => t.work.approve(plan.id)).toThrow('disk full');
    const made = t.store.getState().board.issues.length;
    expect(made).toBe(5);
    fail = false;
    t.work.approve(plan.id);
    expect(t.store.getState().board.issues.filter((i) => i.plan)).toHaveLength(5);
    // And its epics once: the plan's and its 2 milestones'.
    expect(t.store.getState().board.issues).toHaveLength(8);
  });

  it('Claude can’t start tasks on a step-by-step or paused plan; you can', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'step' }, t.claude);
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    tools.write(BODY);
    t.work.approve(plan.id);
    await expect(tools.start('auth')).rejects.toThrow(/step by step/);
    expect(await t.work.startTask(plan.id, 'auth')).toContain('Started');
  });

  it('a task that failed to start doesn’t hold up the others', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.plans.setMaxParallel(plan.id, 1, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    let first = true;
    const start = t.boardWork.start.bind(t.boardWork);
    t.boardWork.start = (async (...a: Parameters<typeof start>) => {
      if (first) {
        first = false;
        throw new Error('no disk');
      }
      return start(...a);
    }) as typeof start;
    t.work.approve(plan.id);
    await tick(10);
    await tick(10);
    expect(t.store.getState().board.issues.filter((i) => i.plan && i.status === 'in_progress')).toHaveLength(1);
  });

  it('the last milestone passing asks for the recap; a check can be asked again', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write({ title: 'Small', goal: '', milestones: [{ id: 'only', title: 'Only', criteria: ['works'], tasks: [{ id: 'x', title: 'X' }] }] });
    t.work.approve(plan.id);
    await tick(5);
    t.board.update(t.store.getState().board.issues[0]!.id, { status: 'done' }, t.me);
    await tick(5);
    expect(t.asked.filter((a) => a.prompt.includes('Check its pass criteria'))).toHaveLength(1);
    t.work.recheck(plan.id, 'only');
    await tick(5);
    expect(t.asked.filter((a) => a.prompt.includes('Check its pass criteria'))).toHaveLength(2);
    t.work.pass(plan.id, 'only');
    expect(t.plans.need(plan.id).status).toBe('done');
    expect(t.asked.at(-1)?.prompt).toContain('Write a short recap');
  });

  it('a message to a task’s Claude is labelled as the plan’s, not yours', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    tools.write(BODY);
    t.work.approve(plan.id);
    await tick(5);
    tools.message('auth', 'Use signed cookies');
    const sent = t.asked.at(-1)!;
    expect(sent.echo).toBe(false);
    expect(sent.prompt).toContain('not the user');
  });

  it('a message to a task’s Claude carries the chain of the plan’s run, one hop on', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    await tick(5);
    t.work.forRun('ws:main', 'p-me', undefined, () => ({ chainId: 'c-7', hop: 3 }))!.tools!.message('auth', 'Use signed cookies');
    expect(t.asked.at(-1)!.chain).toEqual({ chainId: 'c-7', hop: 4 });
  });

  it('a message to a task’s Claude that the chat-links guard refuses is not sent, and the plan’s agent reads why', async () => {
    const t = setup({ sendOn: () => ({ refused: 'hop_limit: too many agents in a row passed this on. Stop sending and end your turn.' }) });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    await tick(5);
    const before = t.asked.length;
    const tools = t.work.forRun('ws:main', 'p-me', undefined, () => ({ chainId: 'c-7', hop: 4 }))!.tools!;
    expect(() => tools.message('auth', 'Use signed cookies', 'steer')).toThrow(/^Not sent to [A-Z]+-\d+: hop_limit: too many agents in a row/);
    expect(t.asked.length).toBe(before);
  });

  it('a message to a task’s Claude goes on in the chain the chat-links guard gives it', async () => {
    const seen: unknown[] = [];
    const t = setup({ sendOn: (chain) => (seen.push(chain), { chain: { chainId: chain.chainId, hop: 9 } }) });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    await tick(5);
    t.work.forRun('ws:main', 'p-me', undefined, () => ({ chainId: 'c-7', hop: 3 }))!.tools!.message('auth', 'Use signed cookies');
    expect(seen).toEqual([{ chainId: 'c-7', hop: 3 }]);
    expect(t.asked.at(-1)!.chain).toEqual({ chainId: 'c-7', hop: 9 });
  });
});

describe('milestones run side by side unless one builds on another', () => {
  /** Two milestones that share nothing, and one that builds on the first. */
  const SIDE: BodyInput = {
    title: 'Polish',
    goal: '',
    milestones: [
      { id: 'channels', title: 'Channels', criteria: ['@ works'], tasks: [{ id: 'mentions', title: 'Mentions' }] },
      { id: 'pilot', title: 'Parallel milestones', criteria: ['both open'], tasks: [{ id: 'runner', title: 'Runner' }] },
      { id: 'header', title: 'Plan header', criteria: ['drawn'], dependsOn: ['pilot'], tasks: [{ id: 'canvas', title: 'Canvas' }] },
    ],
  };

  async function running(body: BodyInput, autonomy: 'step' | 'gated' | 'autopilot' = 'gated', maxParallel = 3) {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy }, t.claude);
    t.plans.setMaxParallel(plan.id, maxParallel, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(body);
    t.work.approve(plan.id);
    await tick(5);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    return { ...t, plan, issue, view };
  }

  it('infers dependencies from blocked_by into other milestones; none without such links', () => {
    const body = normalizeBody(BODY);
    expect(milestoneDeps(body, body.milestones[1]!)).toEqual(['safe']);
    expect(milestoneDeps(body, body.milestones[0]!)).toEqual([]);
    const side = normalizeBody(SIDE);
    expect(side.milestones.map((m) => milestoneDeps(side, m))).toEqual([[], [], ['pilot']]);
    // Said outright, it wins over what blockers would say ([]: alongside from the start).
    const said = normalizeBody({ ...BODY, milestones: [BODY.milestones[0]!, { ...BODY.milestones[1]!, dependsOn: [] }] });
    expect(milestoneDeps(said, said.milestones[1]!)).toEqual([]);
  });

  it('refuses depends_on a later or unknown milestone', () => {
    expect(() => normalizeBody({ title: 'P', goal: '', milestones: [{ id: 'a', title: 'A', dependsOn: ['b'] }, { id: 'b', title: 'B' }] })).toThrow(/comes after it/);
    expect(() => normalizeBody({ title: 'P', goal: '', milestones: [{ id: 'a', title: 'A', dependsOn: ['zz'] }] })).toThrow(/isn't in the plan/);
  });

  it('two independent milestones both open and start; a dependent one waits in the Backlog', async () => {
    const t = await running(SIDE);
    expect(t.view().open.map((m) => m.milestone.id)).toEqual(['channels', 'pilot']);
    expect(t.issue('Mentions').status).toBe('in_progress');
    expect(t.issue('Runner').status).toBe('in_progress');
    expect(t.issue('Canvas').status).toBe('backlog');
    expect(t.view().milestones[2]).toMatchObject({ state: 'later', dependsOn: ['pilot'] });
    expect(t.view().milestones[2]!.tasks[0]).toMatchObject({ state: 'later', why: 'Starts after “Parallel milestones”' });
  });

  it('each milestone has its own check and pass; passing one opens what waited on it', async () => {
    const t = await running(SIDE);
    t.board.update(t.issue('Runner').id, { status: 'in_review' }, t.claude);
    await tick(5);
    const checks = t.asked.filter((a) => a.prompt.includes('Check its pass criteria'));
    expect(checks).toHaveLength(1);
    expect(checks[0]!.prompt).toContain('Parallel milestones');
    expect(t.view().milestones.map((m) => m.state)).toEqual(['running', 'checking', 'later']);
    // While the head Claude checks, the plan waits on Claude, not on you.
    expect(t.view().next).toMatchObject({ kind: 'checking', milestone: { milestone: { id: 'pilot' } } });
    t.work.pass(t.plan.id, 'pilot');
    await tick(5);
    expect(t.view().open.map((m) => m.milestone.id)).toEqual(['channels', 'header']);
    expect(t.issue('Canvas').status).toBe('in_progress');
    expect(t.plans.need(t.plan.id).status).toBe('active');
  });

  it('the limit on tasks at once is the whole plan’s', async () => {
    const t = await running(SIDE, 'gated', 1);
    expect(t.made).toHaveLength(1);
  });

  it('autopilot passes an independent milestone on its own check while the other still runs', async () => {
    const t = await running(SIDE, 'autopilot');
    t.board.update(t.issue('Mentions').id, { status: 'done' }, t.me);
    await tick(5);
    t.work.forRun('ws:main', 'p-me')!.tools!.gate('channels', 'pass', '@ ✓');
    await tick(5);
    expect(t.plans.need(t.plan.id).runs.channels?.passedAt).toBeDefined();
    expect(t.view().milestones.map((m) => m.state)).toEqual(['passed', 'running', 'later']);
  });

  it('step by step applies per milestone: Claude starts nothing there, but the other milestone runs', async () => {
    const t = await running({ ...SIDE, milestones: [{ ...SIDE.milestones[0]!, autonomy: 'step' }, ...SIDE.milestones.slice(1)] });
    expect(t.issue('Mentions').status).toBe('todo');
    expect(t.issue('Runner').status).toBe('in_progress');
    expect(t.view().next).toMatchObject({ kind: 'start', tasks: [{ task: { id: 'mentions' } }] });
    await expect(t.work.forRun('ws:main', 'p-me')!.tools!.start('mentions')).rejects.toThrow(/step by step/);
  });

  it('plan_write / plan_update take depends_on; plan_get says what runs alongside and after what', async () => {
    const write = milestoneInput({ id: 'b', title: 'B', criteria: [], depends_on: ['a'], tasks: [{ title: 'T', blocked_by: ['x'] }] });
    expect(write).toMatchObject({ dependsOn: ['a'], tasks: [{ title: 'T', blockedBy: ['x'] }] });
    expect(toOps([{ op: 'update_milestone', id: 'b', depends_on: [] }])).toEqual([{ op: 'update_milestone', id: 'b', dependsOn: [] }]);
    expect(toOps([{ op: 'add_milestone', milestone: { title: 'C', depends_on: ['b'] } }])[0]).toMatchObject({ op: 'add_milestone', milestone: { title: 'C', dependsOn: ['b'] } });
    const t = await running(SIDE);
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    tools.update(toOps([{ op: 'update_milestone', id: 'header', depends_on: [] }]));
    expect(t.plans.need(t.plan.id).draft!.milestones[2]!.dependsOn).toEqual([]);
    const got = tools.get();
    expect(got).toContain('Depends on no other milestone; runs alongside channels “Channels”, pilot “Parallel milestones”');
    t.work.discard(t.plan.id);
    expect(tools.get()).toContain('Runs after pilot “Parallel milestones”; runs alongside channels “Channels”.');
  });
});

describe('a task that builds on several unfinished tasks starts from their combined work', () => {
  /** Three tasks side by side; one builds on two of them, one on all three. */
  const STACK: BodyInput = {
    title: 'Stack',
    goal: '',
    milestones: [
      {
        id: 'm',
        title: 'Everything',
        criteria: ['works'],
        tasks: [
          { id: 'a', title: 'A' },
          { id: 'b', title: 'B' },
          { id: 'c', title: 'C' },
          { id: 'two', title: 'Two', blockedBy: ['a', 'b'] },
          { id: 'three', title: 'Three', blockedBy: ['a', 'b', 'c'] },
        ],
      },
    ],
  };

  async function running(combine: (key: string, branches: readonly string[]) => CombineResult) {
    const calls: Array<{ key: string; branches: readonly string[] }> = [];
    const t = setup({
      workers: 'task',
      combine: async (_p, key, branches) => {
        calls.push({ key, branches });
        return combine(key, branches);
      },
    });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'gated' }, t.claude);
    t.plans.setMaxParallel(plan.id, 5, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(STACK);
    t.work.approve(plan.id);
    await tick(5);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    const task = (id: string) => view().milestones[0]!.tasks.find((x) => x.task.id === id)!;
    const review = async (...titles: string[]) => {
      for (const title of titles) t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
      await tick(10);
    };
    return { ...t, plan, issue, view, task, review, calls };
  }
  const ok = (key: string): CombineResult => ({ ok: true, branch: `klaud/${key.toLowerCase()}-base` });

  it('2 and 3 unmerged dependencies: each starts from a combined base, never “merge one first”', async () => {
    const t = await running(ok);
    await t.review('A', 'B');
    const [a, b, c] = ['A', 'B', 'C'].map((x) => t.issue(x));
    expect(t.calls[0]).toEqual({ key: t.issue('Two').key, branches: [a!.branch, b!.branch] });
    expect(t.made.at(-1)).toMatchObject({ base: `klaud/${t.issue('Two').key.toLowerCase()}-base`, quiet: true });
    expect(t.issue('Two').status).toBe('in_progress');
    await t.review('C');
    expect(t.calls[1]).toEqual({ key: t.issue('Three').key, branches: [a!.branch, b!.branch, c!.branch] });
    expect(t.made.at(-1)).toMatchObject({ base: `klaud/${t.issue('Three').key.toLowerCase()}-base` });
    expect(t.plans.need(t.plan.id).combining).toBeUndefined();
    expect(JSON.stringify(t.view())).not.toMatch(/merge one first/);
    expect(t.plans.need(t.plan.id).activity.map((e) => e.text).join('\n')).toContain(`combining ${a!.key} and ${b!.key} for ${t.issue('Two').key}`);
  });

  it('contained branches: the combine says one branch is enough, and that one is the start', async () => {
    const t = await running((_key, branches) => ({ ok: true, branch: branches[1]! }));
    await t.review('A', 'B');
    expect(t.made.at(-1)).toMatchObject({ base: t.issue('B').branch });
  });

  it('while combining, the task shows “Combining KLD-x and KLD-y …” and counts as under way', async () => {
    let release: (r: CombineResult) => void = () => undefined;
    const t = setup({ workers: 'task', combine: () => new Promise<CombineResult>((r) => (release = r)) });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'gated' }, t.claude);
    t.plans.setMaxParallel(plan.id, 5, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(STACK);
    t.work.approve(plan.id);
    await tick(5);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    for (const title of ['A', 'B']) t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
    await tick(10);
    const two = planView(t.plans.need(plan.id), t.store.getState().board).milestones[0]!.tasks.find((x) => x.task.id === 'two')!;
    expect(two).toMatchObject({ state: 'running', step: `Combining ${issue('A').key} and ${issue('B').key} …` });
    release({ ok: true, branch: 'klaud/x-base' });
    await tick(10);
    expect(t.made.at(-1)).toMatchObject({ base: 'klaud/x-base' });
  });

  it('a conflict goes to a fixer of its own (BLG-4), not the head Claude; after its run it’s tried again, starts, and the fixer is archived', async () => {
    let fixed = false;
    const t = await running((key) => (fixed ? ok(key) : { ok: false, branch: `klaud/${key.toLowerCase()}-base`, dir: '/tmp/.bases/p/two-base', merging: 'klaud/b', files: ['shared.txt'] }));
    const before = t.made.length;
    await t.review('A', 'B');
    expect(t.made).toHaveLength(before);
    expect(t.task('two')).toMatchObject({ state: 'running', step: `Combining ${t.issue('A').key} and ${t.issue('B').key}: the agent is fixing a conflict in shared.txt` });
    const fixer = t.plans.need(t.plan.id).fixer!;
    expect(fixer).toBeDefined();
    const fx = `ws:${fixer}`;
    expect(t.asked.filter((a) => a.channel === 'ws:main' && a.prompt.includes('/tmp/.bases/p/two-base'))).toHaveLength(0);
    const fixup = t.asked.filter((a) => a.channel === fx && a.prompt.includes('/tmp/.bases/p/two-base'));
    expect(fixup).toHaveLength(1);
    expect(fixup[0]!.prompt).toContain('shared.txt');
    expect(fixup[0]!.echo).toBe(false);
    // The head Claude's conversation hears one line, and the fixer folds into the plan.
    expect(t.store.getState().log.some((l) => l.type === 'system' && l.channel === 'ws:main' && l.text.includes('a Claude of its own is fixing it'))).toBe(true);
    expect(isPlanOwned(t.store.getState(), fixer)).toBe(true);
    // Nothing tries again while its run hasn't come and gone.
    await tick(10);
    expect(t.calls).toHaveLength(1);
    t.run(fx, 'started', 'fix-1');
    await tick(10);
    expect(t.calls).toHaveLength(1);
    fixed = true;
    t.run(fx, 'done', 'fix-1');
    await tick(10);
    expect(t.calls).toHaveLength(2);
    expect(t.made.at(-1)).toMatchObject({ base: `klaud/${t.issue('Two').key.toLowerCase()}-base` });
    expect(t.issue('Two').status).toBe('in_progress');
    expect(t.plans.need(t.plan.id).combining).toBeUndefined();
    expect(t.plans.need(t.plan.id).fixer).toBeUndefined();
    expect(t.archived).toContain(fixer);
  });

  it('a conflict Claude can’t fix waits for you, saying where; Start (or fixing it) carries on', async () => {
    let fixed = false;
    const t = await running((key) => (fixed ? ok(key) : { ok: false, branch: 'b', dir: '/tmp/.bases/p/two-base', merging: 'klaud/b', files: ['shared.txt'] }));
    await t.review('A', 'B');
    const fx = `ws:${t.plans.need(t.plan.id).fixer}`;
    for (const id of ['f1', 'f2']) {
      t.run(fx, 'started', id);
      await tick(10);
      t.run(fx, 'done', id);
      await tick(10);
    }
    // Both asks went to the same fixer, which remembers the first try.
    expect(t.asked.filter((a) => a.channel === fx && a.prompt.includes('/tmp/.bases/p/two-base'))).toHaveLength(2);
    expect(t.task('two')).toMatchObject({ state: 'blocked' });
    expect(t.task('two').why).toBe(`Combining ${t.issue('A').key} and ${t.issue('B').key}: fix the conflict in shared.txt (in /tmp/.bases/p/two-base): it starts once no markers are left`);
    expect(t.view().active.map((x) => x.task.id)).not.toContain('two');
    fixed = true;
    expect(await t.work.startTask(t.plan.id, 'two')).toContain('Started');
    expect(t.issue('Two').status).toBe('in_progress');
  });
});

describe('the plan’s branch: tasks start from it, milestones merge into it, one PR at the end', () => {
  /** A fake of git and GitHub: what was asked, and what it answers. */
  function fakeGit() {
    /** `inRepo`: each git step with the repo it ran in ("merge cal plan/x ← klaud/y"). */
    const log = { published: [] as string[], mainPushed: [] as string[], pushed: [] as string[], ensured: [] as string[], merged: [] as Array<{ into: string; branches: readonly string[] }>, retired: [] as Array<{ ws: string; branch?: string }>, inRepo: [] as string[], readied: [] as number[] };
    /** Branches there already: "plan/x" in every repo, "cal:plan/x" in one. */
    const existing = new Set<string>();
    const inMain = new Set<string>();
    const deleted = new Set<string>();
    const prs = new Map<string, PlanPr>();
    const edited: Array<{ repo: string; number: number; body: string }> = [];
    let conflict: ((branches: readonly string[], repo: string) => CombineResult | undefined) | undefined;
    let mergeError: { why: string; repo?: string } | undefined;
    let held: Promise<void> | undefined;
    const git: PlanGit = {
      ensureBranch: async (p, b) => {
        log.ensured.push(b);
        log.inRepo.push(`ensure ${p} ${b}`);
        const made = !existing.has(b) && !existing.has(`${p}:${b}`);
        existing.add(`${p}:${b}`);
        return { made };
      },
      mergeInto: async (p, into, branches) => {
        log.merged.push({ into, branches });
        log.inRepo.push(`merge ${p} ${into} ← ${branches.join(' ')}`);
        await held;
        return conflict?.(branches, p) ?? { ok: true, branch: into };
      },
      inMain: async (_p, b) => inMain.has(b),
      retire: async (p, ws, branch, into) => {
        log.retired.push({ ws: ws ?? '', ...(branch ? { branch } : {}) });
        log.inRepo.push(`retire ${p} ${branch ?? '-'} into ${into}`);
      },
      findPr: async (p) => prs.get(p),
      openPr: async (p, _branch, title, body) => {
        const number = 7 + prs.size;
        const pr: PlanPr = { number, url: `https://github.com/bob/${p}/pull/${number}`, state: 'OPEN', title, draft: false, checks: 'pending' };
        prs.set(p, pr);
        log.inRepo.push(`open ${p} #${number}`);
        edited.push({ repo: p, number, body });
        return pr;
      },
      editPrBody: async (p, number, body) => void edited.push({ repo: p, number, body }),
      push: async (_p, b) => void log.pushed.push(b),
      mainRef: async () => 'origin/main',
      mergePr: async (p, n, opts) => {
        log.inRepo.push(`mergepr ${p} #${n}${opts?.auto ? ' auto' : ''}`);
        if (mergeError && (!mergeError.repo || mergeError.repo === p)) throw new Error(mergeError.why);
        const pr = prs.get(p)!;
        prs.set(p, opts?.auto ? { ...pr, autoMerge: true } : { ...pr, state: 'MERGED' });
      },
      mergeLocal: async (p) => {
        log.inRepo.push(`mergelocal ${p}`);
        return { ok: true };
      },
      markReady: async (p, n) => {
        log.inRepo.push(`markready ${p} #${n}`);
        log.readied.push(n);
        prs.set(p, { ...prs.get(p)!, draft: false });
      },
      notIn: async (_p, _into, branches) => branches.filter((b) => !deleted.has(b) && !log.merged.some((m) => m.branches.includes(b))),
      gone: async (_p, branches) => branches.filter((b) => deleted.has(b)),
      publish: async (_p, b) => {
        log.published.push(b);
        return { url: 'https://cnb.cool/bob/api' };
      },
      pushMain: async () => {
        log.mainPushed.push('main');
        return 'main';
      },
    };
    /** Merges wait until the returned call lets them finish. */
    const holdMerges = (): (() => void) => {
      let finish = (): void => undefined;
      held = new Promise<void>((r) => (finish = r));
      return () => {
        held = undefined;
        finish();
      };
    };
    const setPr = (pr: PlanPr | undefined, repo = 'api') => (pr ? prs.set(repo, pr) : prs.delete(repo));
    const bodyOf = (repo: string): string | undefined => edited.filter((e) => e.repo === repo).at(-1)?.body;
    return { git, log, existing, inMain, deleted, holdMerges, prs, bodyOf, setPr, setConflict: (c: typeof conflict) => (conflict = c), failMerge: (why: string | undefined, repo?: string) => (mergeError = why ? { why, ...(repo ? { repo } : {}) } : undefined) };
  }

  async function running(autonomy: 'gated' | 'autopilot' = 'gated', body: BodyInput = BODY) {
    const g = fakeGit();
    const t = setup({ git: g.git });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(body);
    t.work.approve(plan.id);
    // Its branch is made, then the milestone's Claude starts from it.
    for (let n = 0; n < 100 && t.made.length < 1; n++) await tick(5);
    await tick(10);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    /** Every task of the first milestone finished, and it passed. */
    const passSafe = async () => {
      for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
      await tick(10);
      t.board.update(issue('Receipts once').id, { status: 'in_review' }, t.claude);
      await tick(10);
      t.work.pass(plan.id, 'safe');
      await settle();
    };
    /** Until nothing is merging any more (or a conflict waits). */
    const settle = async () => {
      await tick(10);
      for (let n = 0; n < 100 && Object.values(t.plans.need(plan.id).merging ?? {}).some((m) => !m.conflict); n++) await tick(5);
      await tick(10);
    };
    return { ...t, ...g, plan, issue, view, passSafe, settle };
  }

  it('approval makes plan/<slug> from main, stored on the plan; every task starts from it', async () => {
    const t = await running();
    expect(t.log.ensured).toEqual(['plan/payments']);
    expect(t.plans.need(t.plan.id).branch).toBe('plan/payments');
    expect(t.plans.need(t.plan.id).activity.map((e) => e.text)).toContain('made the plan’s branch plan/payments from main');
    expect(t.made.map((m) => m.base)).toEqual(['plan/payments']);
  });

  it('a plan/<name> its text names (kept by hand before) is adopted, not made again', async () => {
    const g = fakeGit();
    g.existing.add('plan/klaud-polish-round');
    const t = setup({ git: g.git });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write({ ...BODY, title: 'Klaud polish round: menus, board, plans' });
    t.work.approve(plan.id);
    await tick(10);
    expect(g.log.ensured).toEqual(['plan/klaud-polish-round']);
    expect(t.plans.need(plan.id).activity.map((e) => e.text)).toContain('collects the plan’s work on plan/klaud-polish-round');
  });

  it('passing a milestone merges its task branches into the plan branch: tasks Merged into Plan, worktrees removed, no PR', async () => {
    const t = await running();
    await t.passSafe();
    const keys = ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].map((x) => t.issue(x));
    // One Claude, one branch: merged once, its worktree retired once.
    expect(new Set(keys.map((i) => i.branch)).size).toBe(1);
    expect(t.log.merged).toEqual([{ into: 'plan/payments', branches: [keys[0]!.branch] }]);
    for (const i of keys) {
      const now = t.issue(i.title);
      expect(now.status).toBe('in_plan');
      expect(now.activity.map((a) => a.text)).toContain('merged into plan/payments: “Safe payments” passed');
    }
    expect(t.log.retired).toEqual([{ ws: keys[0]!.worktrees.at(-1), branch: keys[0]!.branch }]);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    expect(t.plans.need(t.plan.id).pr).toBeUndefined();
    expect(t.view().milestones[0]!.tasks.map((x) => x.state)).toEqual(['planned', 'planned', 'planned']);
  });

  describe('a merge under way when the plan closes', () => {
    /** The first milestone's tasks finished and passed; its merge is held until the plan is closed. */
    async function closedWhileMerging(body: BodyInput = BODY) {
      const t = await running('gated', body);
      for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(t.issue(title).id, { status: 'in_review' }, t.claude);
      await tick(10);
      t.board.update(t.issue('Receipts once').id, { status: 'in_review' }, t.claude);
      await tick(10);
      const finish = t.holdMerges();
      t.work.pass(t.plan.id, 'safe');
      await tick(10);
      t.plans.close(t.plan.id, t.me);
      const asked = t.asked.length;
      finish();
      await t.settle();
      const said = t.store.getState().log.filter((l) => l.channel === 'ws:main' && l.type === 'system').map((l) => (l.type === 'system' ? l.text : ''));
      return { ...t, said, askedAfter: () => t.asked.slice(asked) };
    }

    it('passes its milestone, but the next one stays in the Backlog and the home chat hears no Next', async () => {
      const t = await closedWhileMerging();
      expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
      expect(t.issue('Refund endpoint').status).toBe('backlog');
      expect(t.issue('Live keys').status).toBe('backlog');
      expect(t.said.filter((x) => x.includes('Next:'))).toEqual([]);
    });

    it('on the last milestone, starts no recap run', async () => {
      const t = await closedWhileMerging({ ...BODY, milestones: [BODY.milestones[0]!] });
      expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
      expect(t.askedAfter().filter((a) => a.prompt.includes('Write a short recap'))).toEqual([]);
    });
  });

  it('a closed plan opens, merges and finishes nothing new, and its chat’s agent hears nothing of it', async () => {
    const t = await running();
    await t.passSafe();
    t.store.dispatch({ type: 'projects', projects: t.store.getState().projects.map((p) => (p.id === 'api' ? { ...p, scripts: { planDone: { do: 'agent', prompt: 'Move the Jira epic to QA' } } } : p)) });
    t.plans.close(t.plan.id, t.me);
    const before = { ...t.log, merged: t.log.merged.length, asked: t.asked.length };
    await expect(t.work.openPr(t.plan.id)).rejects.toThrow(/closed/);
    await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/closed/);
    await expect(t.work.mergeLocal(t.plan.id)).rejects.toThrow(/closed/);
    await expect(t.work.bringInMain(t.plan.id)).rejects.toThrow(/closed/);
    expect(() => t.work.finish(t.plan.id)).toThrow(/closed/);
    expect(() => t.work.tidyUp(t.plan.id, true)).toThrow(/closed/);
    expect(() => t.work.sendBack(t.plan.id, 'refunds', 'Not yet')).toThrow(/closed/);
    expect(() => t.work.resumeTask(t.plan.id, 'refund-api')).toThrow(/closed/);
    expect(() => t.work.setRoleAgent(t.plan.id, 'planner', null)).toThrow(/closed/);
    expect(() => t.work.setWorkAgent(t.plan.id, null)).toThrow(/closed/);
    await expect(t.work.pilot.startForAgent(t.plan.id, 'receipts', t.claude)).rejects.toThrow(/closed.*Don’t call plan_start_task/);
    expect(t.log.merged).toHaveLength(before.merged);
    expect(t.asked).toHaveLength(before.asked);
    expect(t.issue('Auth on payment routes').status).toBe('in_plan');
  });

  it('a closed plan already in main starts no new round to main', async () => {
    const t = await running();
    await t.passSafe();
    await t.work.mergeLocal(t.plan.id);
    t.plans.close(t.plan.id, t.me);
    const closed = t.plans.need(t.plan.id);
    t.board.planMoved(t.issue('Receipts once').id, 'in_plan', 'merged into plan/payments');
    t.work.pilot.tick();
    expect(t.plans.need(t.plan.id).shipped).toEqual(closed.shipped);
    expect(t.plans.need(t.plan.id).activity).toEqual(closed.activity);
  });

  it('a milestone with a task still being worked on isn’t merged: the pass says why, and nothing is retired', async () => {
    const t = await running();
    for (const title of ['Idempotent webhooks', 'Receipts once']) t.board.update(t.issue(title).id, { status: 'in_review' }, t.claude);
    await tick(10);
    // “Auth on payment routes” has started (its worktree is there) but isn't finished.
    const open = t.issue('Auth on payment routes');
    expect(open).toMatchObject({ status: 'in_progress', worktrees: [expect.any(String)] });
    expect(() => t.work.pass(t.plan.id, 'safe')).toThrow(`“Safe payments” can’t be merged yet: ${open.key} is`);
    await t.settle();
    expect(t.log.merged).toEqual([]);
    expect(t.log.retired).toEqual([]);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeUndefined();
    // Finished: now it merges, and only In Review tasks are retired.
    t.board.update(open.id, { status: 'in_review' }, t.claude);
    await tick(10);
    t.work.pass(t.plan.id, 'safe');
    await t.settle();
    expect(t.log.retired).toHaveLength(1);
  });

  it('on an origin that isn’t GitHub: a passed milestone pushes the plan’s branch (its merge request page kept), and Merge into Main pushes main', async () => {
    const t = await running();
    await t.passSafe();
    await waitFor(() => t.log.published.length > 0);
    expect(t.log.published).toEqual(['plan/payments']);
    expect(t.plans.need(t.plan.id).published?.api?.url).toBe('https://cnb.cool/bob/api');
    await t.work.mergeLocal(t.plan.id);
    expect(t.log.mainPushed).toEqual(['main']);
  });

  it('a task branch deleted outside Beluga doesn’t stop the milestone: nothing merged, it passes, and the plan says so', async () => {
    const t = await running();
    const keys = ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].map((x) => t.issue(x));
    const branch = keys.find((i) => i.branch)!.branch!;
    t.deleted.add(branch);
    await t.passSafe();
    expect(t.log.merged).toEqual([]);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    expect(t.plans.need(t.plan.id).runs.safe?.mergeFailed).toBeUndefined();
    for (const i of keys) expect(t.issue(i.title).status).toBe('in_plan');
    expect(t.plans.need(t.plan.id).activity.some((e) => e.kind === 'problem' && e.text.includes(branch))).toBe(true);
  });

  it('passed anyway with its tasks not In Review: passes, but says their branch isn’t in the plan’s branch, and they don’t read as merged', async () => {
    const t = await running();
    const keys = ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].map((x) => t.issue(x));
    const branch = keys.find((i) => i.branch)!.branch!;
    // Their worktree deleted before they finished, back in Todo, the plan paused (the branch is still there): nothing In Review, nothing at work.
    t.work.setPaused(t.plan.id, true);
    for (const ws of new Set(keys.flatMap((i) => i.worktrees.slice(-1)))) t.board.worktreeGone(ws, true, 'deleted');
    for (const i of keys) t.board.update(i.id, { status: 'todo' }, t.claude);
    await tick(10);
    t.work.pass(t.plan.id, 'safe');
    await t.settle();
    expect(t.log.merged).toEqual([]);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    const problem = t.plans.need(t.plan.id).activity.find((e) => e.kind === 'problem' && e.text.startsWith('passed “Safe payments” without'));
    expect(problem?.text).toContain(`${branch} isn’t in plan/payments`);
    for (const i of keys) expect(t.issue(i.title).status).not.toBe('in_plan');
  });

  it('tidy up answered No: nothing is merged or cleared away, and it isn’t offered again', async () => {
    const g = fakeGit();
    g.existing.add('plan/payments');
    const t = setup({ git: g.git });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].forEach((title, n) => {
      t.board.linkWorktree(issue(title).id, `old${n}`, { branch: `klaud/old-${n}` }, t.claude);
      t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
    });
    t.plans.pass(plan.id, 'safe', t.me);
    for (let n = 0; n < 100 && !t.plans.need(plan.id).branch; n++) await tick(5);
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    expect(tidyOffer(view())).toHaveLength(3);
    t.work.tidyUp(plan.id, false);
    await tick(20);
    expect(tidyOffer(view())).toEqual([]);
    expect(g.log.merged).toEqual([]);
    expect(g.log.retired).toEqual([]);
    expect(issue('Idempotent webhooks').status).toBe('in_review');
  });

  it('a task of the next milestone starts from the plan branch as it is now (the passed work merged in)', async () => {
    const t = await running();
    await t.passSafe();
    expect(t.issue('Refund endpoint').status).toBe('in_progress');
    expect(t.made.at(-1)).toMatchObject({ base: 'plan/payments' });
    expect(t.view().milestones[1]!.tasks.find((x) => x.task.id === 'refund-api')?.base).toBeUndefined();
  });

  it('a conflict goes to the plan’s fixer; the plan says so and the milestone stays open until it’s merged', async () => {
    const t = await running();
    let fixed = false;
    t.setConflict((branches) => (fixed ? undefined : { ok: false, branch: 'plan/payments', dir: '/tmp/.bases/p/plan-payments', merging: branches[0]!, files: ['src/webhooks.ts'] }));
    await t.passSafe();
    // The milestone's one branch (all its tasks') is named.
    const key = t.issue('Idempotent webhooks').branch;
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeUndefined();
    expect(t.view().next).toMatchObject({ kind: 'merging', text: `Fixing a merge conflict in ${key}` });
    expect(t.view().milestones[0]!.state).toBe('merging');
    expect(t.issue('Auth on payment routes').status).toBe('in_review');
    const fx = `ws:${t.plans.need(t.plan.id).fixer}`;
    expect(fx).not.toBe('ws:main');
    const fixup = t.asked.filter((a) => a.channel === fx && a.prompt.includes('/tmp/.bases/p/plan-payments'));
    expect(fixup).toHaveLength(1);
    expect(fixup[0]!.prompt).toContain('src/webhooks.ts');
    expect(t.issue('Refund endpoint').status).not.toBe('in_progress');
    // Tried again once the fixer's run came and went.
    t.run(fx, 'started', 'fix-1');
    await tick(10);
    expect(t.log.merged).toHaveLength(1);
    fixed = true;
    t.run(fx, 'done', 'fix-1');
    await t.settle();
    expect(t.log.merged).toHaveLength(2);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    expect(t.plans.need(t.plan.id).merging).toBeUndefined();
    expect(t.issue('Idempotent webhooks').status).toBe('in_plan');
  });

  it('on autopilot a passing check merges and moves on by itself', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(t.issue(title).id, { status: 'in_review' }, t.claude);
    await tick(10);
    t.board.update(t.issue('Receipts once').id, { status: 'in_review' }, t.claude);
    await tick(10);
    t.work.forRun('ws:main', 'p-me')!.tools!.gate('safe', 'pass', 'ok');
    await t.settle();
    expect(t.log.merged).toHaveLength(1);
    expect(t.issue('Receipts once').status).toBe('in_plan');
  });

  it('the last milestone passing offers Open PR; the PR merging moves every Merged into Plan task to Done at once', async () => {
    const t = await running();
    await t.passSafe();
    t.board.update(t.issue('Refund endpoint').id, { status: 'in_review' }, t.claude);
    t.board.update(t.issue('Live keys').id, { status: 'canceled' }, t.me);
    await tick(10);
    t.work.pass(t.plan.id, 'refunds');
    await t.settle();
    expect(t.plans.need(t.plan.id).status).toBe('done');
    expect(t.view().next).toMatchObject({ kind: 'ship', branch: 'plan/payments' });
    await t.work.openPr(t.plan.id);
    expect(t.view().next).toMatchObject({ kind: 'ship', pr: { number: 7, state: 'OPEN' } });
    expect(t.issue('Refund endpoint').status).toBe('in_plan');
    t.setPr({ ...t.plans.need(t.plan.id).pr!, state: 'MERGED' });
    await t.work.pilot.pollPrs();
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once', 'Refund endpoint']) {
      expect(t.issue(title).status).toBe('done');
      expect(t.issue(title).activity.map((a) => a.text)).toContain('merged into main via #7');
    }
    expect(t.issue('Live keys').status).toBe('canceled');
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 7 });
    expect(t.view().next.kind).toBe('done');
  });

  it('work merged into the plan after it reached main goes to main again, in a new PR; the merged one ships none of it', async () => {
    const t = await running();
    await t.passSafe();
    t.board.update(t.issue('Refund endpoint').id, { status: 'in_review' }, t.claude);
    t.board.update(t.issue('Live keys').id, { status: 'canceled' }, t.me);
    await tick(10);
    t.work.pass(t.plan.id, 'refunds');
    await t.settle();
    await t.work.openPr(t.plan.id);
    t.setPr({ ...t.plans.need(t.plan.id).pr!, state: 'MERGED' });
    await t.work.pilot.pollPrs();
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 7 });
    // Later work merged into the plan's branch (a milestone added and passed since): here, a fix to the refund endpoint.
    t.board.planMoved(t.issue('Refund endpoint').id, 'in_plan', 'merged into plan/payments');
    t.work.pilot.tick();
    expect(t.plans.need(t.plan.id)).toMatchObject({ shippedBefore: [7] });
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    expect(t.plans.need(t.plan.id).pr).toBeUndefined();
    expect(t.view().next).toMatchObject({ kind: 'ship', branch: 'plan/payments' });
    // GitHub still finds the branch's merged #7: that ships nothing.
    await t.work.pilot.pollPrs();
    expect(t.issue('Refund endpoint').status).toBe('in_plan');
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    // Its new PR merging does.
    t.setPr({ number: 8, url: 'https://github.com/bob/api/pull/8', state: 'MERGED', title: 'Payments', draft: false, checks: 'none' });
    await t.work.pilot.pollPrs();
    expect(t.issue('Refund endpoint').status).toBe('done');
    expect(t.issue('Refund endpoint').activity.map((a) => a.text)).toContain('merged into main via #8');
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 8 });
  });

  it('a milestone whose merge fails (not a conflict) keeps why on it until it’s passed again', async () => {
    const t = await running();
    t.setConflict(() => {
      throw new Error('fatal: plan/payments is checked out with uncommitted changes\nmore');
    });
    await t.passSafe();
    const run = () => t.plans.need(t.plan.id).runs['safe'];
    expect(run()?.passedAt).toBeUndefined();
    expect(run()?.mergeFailed?.reason).toBe('fatal: plan/payments is checked out with uncommitted changes');
    t.setConflict(undefined);
    t.work.pass(t.plan.id, 'safe');
    expect(run()?.mergeFailed).toBeUndefined();
    await t.settle();
    expect(run()?.passedAt).toBeDefined();
  });

  it('on autopilot a failed merge (not a conflict) waits for Pass Again instead of passing it over and over', async () => {
    const t = await running('autopilot');
    let tries = 0;
    t.setConflict(() => {
      tries++;
      throw new Error('merge: beluga/kld-9 - not something we can merge');
    });
    for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(t.issue(title).id, { status: 'in_review' }, t.claude);
    await tick(10);
    t.board.update(t.issue('Receipts once').id, { status: 'in_review' }, t.claude);
    await tick(10);
    t.work.forRun('ws:main', 'p-me')!.tools!.gate('safe', 'pass', 'ok');
    await t.settle();
    await tick(50);
    const run = () => t.plans.need(t.plan.id).runs['safe'];
    expect(tries).toBe(1);
    expect(run()?.mergeFailed?.reason).toBe('merge: beluga/kld-9 - not something we can merge');
    expect(t.plans.need(t.plan.id).merging?.['safe']).toBeUndefined();
    t.setConflict(undefined);
    t.work.pass(t.plan.id, 'safe');
    await t.settle();
    expect(run()?.passedAt).toBeDefined();
  });

  /** On Autopilot: the first milestone finished, checked and passed by Autopilot, and its merge failed. */
  async function failedOnAutopilot() {
    const t = await running('autopilot');
    let tries = 0;
    t.setConflict(() => {
      tries++;
      throw new Error('fatal: plan/payments is checked out with uncommitted changes');
    });
    for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(t.issue(title).id, { status: 'in_review' }, t.claude);
    await tick(10);
    t.board.update(t.issue('Receipts once').id, { status: 'in_review' }, t.claude);
    await tick(10);
    t.work.forRun('ws:main', 'p-me')!.tools!.gate('safe', 'pass', 'ok');
    await t.settle();
    await tick(50);
    return { ...t, tries: () => tries, run: () => t.plans.need(t.plan.id).runs['safe'] };
  }

  it('on autopilot a failed merge is yours to pass again: the plan says so, and Needs You (the phone too) asks', async () => {
    const t = await failedOnAutopilot();
    expect(t.run()?.mergeFailed).toBeDefined();
    expect(t.view().next).toMatchObject({ kind: 'pass', milestone: { milestone: { id: 'safe' } } });
    const card = needsYou(t.store.getState()).find((n) => n.id === `plan:${t.plan.id}:pass:safe`);
    expect(card?.title).toBe('“Safe payments” couldn’t merge: pass it again?');
    expect(card?.detail).toBe('fatal: plan/payments is checked out with uncommitted changes');
    expect(card?.actions.map((a) => a.method)).toEqual(['plans.pass', 'plans.recheck']);
  });

  it('on autopilot a new round (Check Again) forgets the failed merge, and a passing check passes it again', async () => {
    const t = await failedOnAutopilot();
    expect(t.tries()).toBe(1);
    t.setConflict(undefined);
    t.work.recheck(t.plan.id, 'safe');
    expect(t.run()?.mergeFailed).toBeUndefined();
    expect(t.run()?.passedAt).toBeUndefined();
    await tick(20);
    t.work.forRun('ws:main', 'p-me')!.tools!.gate('safe', 'pass', 'ok again');
    await t.settle();
    await tick(50);
    expect(t.run()?.passedAt).toBeDefined();
    expect(t.log.merged.length).toBe(2);
  });

  it('Merge on GitHub pushes the branch first, asks GitHub again, and says GitHub’s no in plain words', async () => {
    const t = await running();
    await t.passSafe();
    await t.work.openPr(t.plan.id);
    t.log.pushed.length = 0;
    // GitHub says no: the reason in words, nothing shipped.
    t.failMerge('GraphQL: At least 1 approving review is required by reviewers with write access. (mergePullRequest)');
    await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/approving review/);
    expect(t.log.pushed).toEqual(['plan/payments']);
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    // Merge When Checks Pass: queued, shown as auto-merge on.
    t.failMerge(undefined);
    await t.work.mergePr(t.plan.id, { auto: true });
    expect(t.plans.need(t.plan.id).pr).toMatchObject({ state: 'OPEN', autoMerge: true });
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    // Merged on GitHub meanwhile: the click finds it merged, and the plan ships.
    t.setPr({ ...t.plans.need(t.plan.id).pr!, state: 'MERGED' });
    await t.work.mergePr(t.plan.id);
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 7 });
  });

  it('a PR that conflicts with main: Resolve Conflicts merges main into the plan’s branch, a conflict goes to the plan’s Claude, then it’s pushed', async () => {
    const t = await running();
    await t.passSafe();
    await t.work.openPr(t.plan.id);
    let fixed = false;
    t.setConflict((branches) => (fixed || branches[0] !== 'origin/main' ? undefined : { ok: false, branch: 'plan/payments', dir: '/tmp/.bases/p/plan-payments', merging: 'origin/main', files: ['src/pay.ts'] }));
    t.log.pushed.length = 0;
    await t.work.bringInMain(t.plan.id);
    expect(t.plans.need(t.plan.id).mainMerge).toMatchObject({ main: 'origin/main', conflict: { files: ['src/pay.ts'] } });
    expect(t.asked.at(-1)?.prompt).toContain('merging origin/main into the plan\'s branch plan/payments');
    expect(t.log.pushed).toEqual([]);
    fixed = true;
    await t.work.bringInMain(t.plan.id);
    expect(t.plans.need(t.plan.id).mainMerge).toBeUndefined();
    expect(t.log.pushed).toEqual(['plan/payments']);
    expect(t.plans.need(t.plan.id).activity.map((e) => e.text)).toContain('merged origin/main into plan/payments');
  });

  it('a draft PR is marked ready from Beluga, then merged: no trip to GitHub', async () => {
    const t = await running();
    await t.passSafe();
    await t.work.openPr(t.plan.id);
    t.setPr({ ...t.plans.need(t.plan.id).pr!, draft: true });
    await t.work.mergePr(t.plan.id);
    expect(t.log.readied).toEqual([7]);
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 7 });
  });

  it('a PR closed on GitHub is said at once on Merge, not merged', async () => {
    const t = await running();
    await t.passSafe();
    await t.work.openPr(t.plan.id);
    t.setPr({ ...t.plans.need(t.plan.id).pr!, state: 'CLOSED' });
    await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/closed on GitHub/);
    expect(t.plans.need(t.plan.id).pr?.state).toBe('CLOSED');
  });

  it('a PR closed without merging leaves its tasks Merged into Plan and says so on the plan', async () => {
    const t = await running();
    await t.passSafe();
    t.setPr({ number: 9, url: 'https://github.com/bob/api/pull/9', state: 'OPEN', title: 'Payments', draft: false, checks: 'none' });
    await t.work.pilot.pollPrs();
    t.setPr({ number: 9, url: 'https://github.com/bob/api/pull/9', state: 'CLOSED', title: 'Payments', draft: false, checks: 'none' });
    await t.work.pilot.pollPrs();
    expect(t.issue('Auth on payment routes').status).toBe('in_plan');
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    expect(t.plans.need(t.plan.id).activity.map((e) => e.text)).toContain('pull request #9 was closed without merging: its tasks stay merged into the plan');
  });

  it('a tick looks only at a PR that’s due (a conflict seen just now waits its beat); looking now sees it solved', async () => {
    const t = await running();
    await t.passSafe();
    await t.work.openPr(t.plan.id);
    const open = t.plans.need(t.plan.id).pr!;
    t.setPr({ ...open, conflicts: true });
    await t.work.pilot.pollPrs('tick');
    expect(t.plans.need(t.plan.id).pr?.conflicts).toBe(true);
    t.setPr({ ...open, conflicts: false });
    await t.work.pilot.pollPrs('tick');
    await t.work.pilot.pollPrs('focus');
    expect(t.plans.need(t.plan.id).pr?.conflicts).toBe(true);
    await t.work.pilot.pollPrs();
    expect(t.plans.need(t.plan.id).pr?.conflicts).toBeUndefined();
  });

  it('Merge into main locally: every Merged into Plan task is Done', async () => {
    const t = await running();
    await t.passSafe();
    await t.work.mergeLocal(t.plan.id);
    expect(t.issue('Auth on payment routes').status).toBe('done');
    expect(t.issue('Auth on payment routes').activity.map((a) => a.text)).toContain('merged into main here, with the plan');
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'local' });
  });

  it('the project’s own last step (beluga.json planDone): tasks move to its status, or its agent is asked; nothing is merged', async () => {
    const t = await running();
    await t.passSafe();
    const planDone = (step: PlanDone): void => t.store.dispatch({ type: 'projects', projects: t.store.getState().projects.map((p) => (p.id === 'api' ? { ...p, scripts: { planDone: step } } : p)) });
    // Opening a PR or merging here is their own step.
    expect(() => t.work.finish(t.plan.id)).toThrow(/pull request or merge/);
    planDone({ do: 'agent', prompt: 'Move the Jira epic to QA' });
    const before = t.asked.length;
    t.work.finish(t.plan.id);
    expect(t.asked.slice(before)).toEqual([expect.objectContaining({ channel: t.plans.need(t.plan.id).home, prompt: expect.stringContaining('Move the Jira epic to QA') })]);
    expect(t.issue('Auth on payment routes').status).toBe('in_plan');
    // It ran: the agent isn't asked again until something else happens on the plan.
    expect(() => t.work.finish(t.plan.id)).toThrow(/ran already/);
    expect(t.asked.length).toBe(before + 1);
    t.plans.note(t.plan.id, 'note', 'something else', { kind: 'beluga' });
    planDone({ do: 'status', status: 'in_review' });
    t.work.finish(t.plan.id);
    expect(t.issue('Auth on payment routes').status).toBe('in_review');
    expect(() => t.work.finish(t.plan.id)).toThrow(/ran already/);
    // Nothing left in the plan to move (a first click too): it still runs, and says so.
    t.plans.note(t.plan.id, 'note', 'something else', { kind: 'beluga' });
    t.work.finish(t.plan.id);
    expect(t.plans.need(t.plan.id).activity.at(-1)?.text).toMatch(/no task was left/);
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
  });

  it('a plan adopting a branch offers to tidy up, and only on Yes: a passed milestone still in review is merged (not passed again); tasks in main go to Done', async () => {
    const g = fakeGit();
    // Made by hand, before Klaud had plan branches.
    g.existing.add('plan/payments');
    const t = setup({ git: g.git });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    // What the plan looked like before (synchronously, before the pilot's first look).
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].forEach((title, n) => {
      t.board.linkWorktree(issue(title).id, `old${n}`, { branch: `klaud/old-${n}` }, t.claude);
      t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
    });
    g.inMain.add('klaud/old-0');
    t.plans.pass(plan.id, 'safe', t.me);
    const passes = t.plans.need(plan.id).activity.filter((e) => e.kind === 'passed').length;
    for (let n = 0; n < 100 && !t.plans.need(plan.id).branch; n++) await tick(5);
    await tick(20);
    // Never by itself (nor after a restart): offered, with the list, until you say Yes.
    expect(g.log.merged).toEqual([]);
    expect(g.log.retired).toEqual([]);
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    expect(tidyOffer(view()).map((x) => x.issue!.title)).toEqual(['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']);
    t.work.tidyUp(plan.id, true);
    for (let n = 0; n < 100 && t.plans.need(plan.id).merging && Object.keys(t.plans.need(plan.id).merging!).length; n++) await tick(5);
    await tick(10);
    expect(tidyOffer(view())).toEqual([]);
    expect(g.log.ensured).toEqual(['plan/payments']);
    expect(g.log.merged).toEqual([{ into: 'plan/payments', branches: ['klaud/old-1', 'klaud/old-2'] }]);
    expect(issue('Auth on payment routes').status).toBe('done');
    expect(issue('Idempotent webhooks').status).toBe('in_plan');
    expect(issue('Receipts once').status).toBe('in_plan');
    expect(t.plans.need(plan.id).caughtUp).toBe(true);
    expect(t.plans.need(plan.id).activity.filter((e) => e.kind === 'passed' && e.text.startsWith('passed')).length).toBe(passes);
    // Once: nothing is merged again.
    t.work.pilot.schedule();
    await tick(20);
    expect(g.log.merged).toHaveLength(1);
  });

  it('Merged into Plan is a column of its own between In Review and Done; its worktree going away asks nothing', async () => {
    const t = await running();
    await t.passSafe();
    const i = t.issue('Auth on payment routes');
    t.board.worktreeGone(i.worktrees.at(-1)!, true, 'archived');
    expect(t.issue(i.title).worktreeGone).toBeUndefined();
    const { ISSUE_STATUSES, STATUS_INFO } = await import('../src/core/board/model.js');
    expect(ISSUE_STATUSES.slice(3, 6)).toEqual(['in_review', 'in_plan', 'done']);
    expect(STATUS_INFO.in_plan.label).toBe('Merged into Plan');
  });

  describe('across repos: a plan branch in each (BLG-13)', () => {
    const ACROSS: BodyInput = {
      title: 'Invites',
      goal: 'One feature across three repos',
      milestones: [
        { id: 'hooks', title: 'Transcripts', tasks: [{ id: 'hook', title: 'Transcript hook' }] },
        { id: 'contract', title: 'Invite API', repos: ['cal'], tasks: [{ id: 'schema', title: 'Invite schema' }] },
        { id: 'desktop', title: 'Desktop invites', repos: ['desk'], dependsOn: ['contract'], tasks: [{ id: 'ui', title: 'Invite UI', blockedBy: ['schema'] }] },
      ],
    };

    async function across() {
      const g = fakeGit();
      // calendar-api kept one by hand: adopted there, made in the others.
      g.existing.add('cal:plan/invites');
      const t = setup({ git: g.git });
      t.store.dispatch({ type: 'projects', projects: [...t.store.getState().projects, project('cal', 'calendar-api'), project('desk', 'calendar-desktop')] });
      const plan = t.plans.create({ projectId: 'api', repos: ['api', 'cal', 'desk'], home: 'ws:main', autonomy: 'gated' }, t.claude);
      t.work.forRun('ws:main', 'p-me')!.tools!.write(ACROSS);
      t.work.approve(plan.id);
      for (let n = 0; n < 100 && t.made.length < 2; n++) await tick(5);
      await tick(10);
      const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
      const settle = async () => {
        await tick(10);
        for (let n = 0; n < 100 && Object.values(t.plans.need(plan.id).merging ?? {}).some((m) => !m.conflict); n++) await tick(5);
        await tick(10);
      };
      return { ...t, ...g, plan, issue, settle };
    }

    it('approving makes plan/<slug> in every repo (adopting one that’s there), the primary last; each milestone starts from its repo’s', async () => {
      const t = await across();
      expect(t.log.inRepo.filter((l) => l.startsWith('ensure'))).toEqual(['ensure cal plan/invites', 'ensure desk plan/invites', 'ensure api plan/invites']);
      const plan = t.plans.need(t.plan.id);
      expect(plan.branch).toBe('plan/invites');
      expect(plan.branches).toEqual({ api: 'plan/invites', cal: 'plan/invites', desk: 'plan/invites' });
      const said = plan.activity.map((e) => e.text);
      expect(said).toContain('collects the plan’s work on plan/invites in calendar-api');
      expect(said).toContain('made the plan’s branch plan/invites from main in calendar-desktop');
      const worktrees = t.store.getState().projects.flatMap((p) => p.workspaces).filter((w) => w.kind === 'worktree');
      expect(worktrees.map((w) => w.projectId).sort()).toEqual(['api', 'cal']);
      expect(t.made.map((m) => m.base)).toEqual(['plan/invites', 'plan/invites']);
      // Never made twice: another look changes nothing.
      t.work.pilot.schedule();
      await tick(20);
      expect(t.log.ensured).toHaveLength(3);
    });

    it('passing a milestone merges only into its repo’s plan branch and retires against it', async () => {
      const t = await across();
      const schema = t.issue('Invite schema');
      t.board.update(schema.id, { status: 'in_review' }, t.claude);
      await tick(10);
      t.work.pass(t.plan.id, 'contract');
      await t.settle();
      const branch = t.issue('Invite schema').branch!;
      expect(t.log.inRepo.filter((l) => l.startsWith('merge'))).toEqual([`merge cal plan/invites ← ${branch}`]);
      for (let n = 0; n < 50 && !t.log.inRepo.some((l) => l.startsWith('retire')); n++) await tick(5);
      expect(t.log.inRepo.filter((l) => l.startsWith('retire'))).toEqual([`retire cal ${branch} into plan/invites`]);
      expect(t.issue('Invite schema').status).toBe('in_plan');
      expect(t.plans.need(t.plan.id).activity.map((e) => e.text)).toContain(`merged ${schema.key} into plan/invites in calendar-api`);
      expect(t.plans.need(t.plan.id).runs.contract?.passedAt).toBeDefined();
    });

    it('a conflict says which repo it’s in; the others aren’t touched', async () => {
      const t = await across();
      t.setConflict((branches, repo) => (repo === 'cal' ? { ok: false, branch: 'plan/invites', dir: '/tmp/.bases/cal/plan-invites', merging: branches[0]!, files: ['src/invite.ts'] } : undefined));
      t.board.update(t.issue('Invite schema').id, { status: 'in_review' }, t.claude);
      await tick(10);
      t.work.pass(t.plan.id, 'contract');
      await t.settle();
      const conflict = t.plans.need(t.plan.id).merging?.contract?.conflict;
      expect(conflict).toMatchObject({ projectId: 'cal', dir: '/tmp/.bases/cal/plan-invites', key: t.issue('Invite schema').key });
      expect(t.log.inRepo.some((l) => l.startsWith('merge api') || l.startsWith('merge desk'))).toBe(false);
      expect(t.plans.need(t.plan.id).activity.some((e) => e.text.startsWith('merging “Invite API” into plan/invites in calendar-api:'))).toBe(true);
    });

    describe('shipping: one PR per repo, linked, merged upstream first (BLG-16)', () => {
      const CHAIN: BodyInput = {
        title: 'Invites',
        goal: 'One feature across three repos',
        milestones: [
          { id: 'contract', title: 'Invite API', repos: ['cal'], tasks: [{ id: 'schema', title: 'Invite schema' }] },
          { id: 'desktop', title: 'Desktop invites', repos: ['desk'], dependsOn: ['contract'], tasks: [{ id: 'ui', title: 'Invite UI' }] },
          { id: 'hooks', title: 'Transcripts', dependsOn: ['desktop'], tasks: [{ id: 'hook', title: 'Transcript hook' }] },
        ],
      };

      async function shipping() {
        const g = fakeGit();
        const t = setup({ git: g.git });
        t.store.dispatch({ type: 'projects', projects: [...t.store.getState().projects, project('cal', 'calendar-api'), project('desk', 'calendar-desktop')] });
        const plan = t.plans.create({ projectId: 'api', repos: ['api', 'cal', 'desk'], home: 'ws:main', autonomy: 'gated' }, t.claude);
        t.work.forRun('ws:main', 'p-me')!.tools!.write(CHAIN);
        t.work.approve(plan.id);
        for (let n = 0; n < 100 && Object.keys(t.plans.need(plan.id).branches ?? {}).length < 3; n++) await tick(5);
        const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
        const settle = async () => {
          await tick(10);
          for (let n = 0; n < 100 && Object.values(t.plans.need(plan.id).merging ?? {}).some((m) => !m.conflict); n++) await tick(5);
          await tick(10);
        };
        for (const [id, title] of [['contract', 'Invite schema'], ['desktop', 'Invite UI'], ['hooks', 'Transcript hook']] as const) {
          await tick(10);
          t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
          await tick(10);
          t.work.pass(plan.id, id);
          await settle();
        }
        const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
        const said = () => t.plans.need(plan.id).activity.map((e) => e.text);
        return { ...t, ...g, plan, issue, view, said };
      }

      it('Open PRs opens one per repo, upstream first, each body linking the other two by owner/repo#N', async () => {
        const t = await shipping();
        expect(t.plans.need(t.plan.id).status).toBe('done');
        expect(t.view().next).toMatchObject({ kind: 'ship' });
        await t.work.openPr(t.plan.id);
        expect(t.log.inRepo.filter((l) => l.startsWith('open'))).toEqual(['open cal #7', 'open desk #8', 'open api #9']);
        const plan = t.plans.need(t.plan.id);
        expect(Object.fromEntries(Object.entries(plan.prs ?? {}).map(([r, pr]) => [r, pr.number]))).toEqual({ cal: 7, desk: 8, api: 9 });
        expect(plan.pr?.number).toBe(9);
        const refs: Record<string, string> = { cal: 'bob/cal#7', desk: 'bob/desk#8', api: 'bob/api#9' };
        for (const repo of ['cal', 'desk', 'api']) {
          const body = t.bodyOf(repo)!;
          expect(body).toContain('## Linked pull requests');
          for (const other of Object.keys(refs).filter((r) => r !== repo)) expect(body).toContain(refs[other]);
          expect(body).not.toContain(refs[repo]);
        }
        expect(t.bodyOf('cal')).toContain('## Invite API');
        expect(t.bodyOf('cal')).not.toContain('## Desktop invites');
        expect(t.bodyOf('api')).toMatch(/1\. bob\/cal#7 \(calendar-api\)\n2\. bob\/desk#8 \(calendar-desktop\)\n3\. this one \(bob-api\)/);
        expect(t.said()).toContain('opened pull request bob/desk#8: plan/invites → main in calendar-desktop');
        t.log.inRepo.length = 0;
        await t.work.openPr(t.plan.id);
        expect(t.log.inRepo.filter((l) => l.startsWith('open'))).toEqual([]);
      });

      it('Merge All goes upstream first, stops at the first failure naming the repo; Done only once every PR is merged', async () => {
        const t = await shipping();
        await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/Open the PRs first: calendar-api, calendar-desktop, bob-api have no pull request yet/);
        await t.work.openPr(t.plan.id);
        t.failMerge('GraphQL: At least 1 approving review is required by reviewers with write access. (mergePullRequest)', 'desk');
        await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/^Merge All stopped at calendar-desktop \(calendar-api merged before it\): .*approving review/);
        expect(t.log.inRepo.filter((l) => l.startsWith('mergepr'))).toEqual(['mergepr cal #7', 'mergepr desk #8']);
        const half = t.plans.need(t.plan.id);
        expect(half.shipped).toBeUndefined();
        expect(Object.keys(half.shippedIn ?? {})).toEqual(['cal']);
        expect(t.issue('Invite schema').status).toBe('done');
        expect(t.issue('Invite schema').activity.map((a) => a.text)).toContain('merged into main via bob/cal#7');
        expect(t.issue('Invite UI').status).toBe('in_plan');
        expect(t.view().next).toMatchObject({ kind: 'ship', repos: [{ projectId: 'cal', pr: { state: 'MERGED' }, shipped: { how: 'pr' } }, { projectId: 'desk', pr: { number: 8, state: 'OPEN' } }, { projectId: 'api', branch: 'plan/invites' }] });
        expect(t.said().some((s) => s.startsWith('Merge All stopped at calendar-desktop'))).toBe(true);
        t.failMerge(undefined);
        await t.work.mergePr(t.plan.id);
        expect(t.log.inRepo.filter((l) => l.startsWith('mergepr'))).toEqual(['mergepr cal #7', 'mergepr desk #8', 'mergepr desk #8', 'mergepr api #9']);
        expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 9 });
        for (const title of ['Invite schema', 'Invite UI', 'Transcript hook']) expect(t.issue(title).status).toBe('done');
        expect(t.view().next.kind).toBe('done');
        expect(t.said()).toContain('every repo’s work is in main (3 repos)');
      });

      it('Merge All still merges the other repos when the plan’s own repo is in main already', async () => {
        const t = await shipping();
        await t.work.openPr(t.plan.id);
        await t.work.mergePr(t.plan.id, {}, 'api');
        expect(Object.keys(t.plans.need(t.plan.id).shippedIn ?? {})).toEqual(['api']);
        await t.work.openPr(t.plan.id);
        await t.work.mergePr(t.plan.id);
        expect(t.log.inRepo.filter((l) => l.startsWith('mergepr'))).toEqual(['mergepr api #9', 'mergepr cal #7', 'mergepr desk #8']);
        expect(t.plans.need(t.plan.id).shipped).toBeDefined();
        for (const title of ['Invite schema', 'Invite UI', 'Transcript hook']) expect(t.issue(title).status).toBe('done');
      });

      it('merging here skips the plan’s own repo when it’s in main already', async () => {
        const t = await shipping();
        await t.work.mergeLocal(t.plan.id, 'api');
        await t.work.mergeLocal(t.plan.id);
        expect(t.log.inRepo.filter((l) => l.startsWith('mergelocal'))).toEqual(['mergelocal api', 'mergelocal cal', 'mergelocal desk']);
        expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'local' });
      });

      it('Merge When Checks Pass turns auto-merge on one repo at a time, the next once the one before it merges', async () => {
        const t = await shipping();
        await t.work.openPr(t.plan.id);
        await t.work.mergePr(t.plan.id, { auto: true });
        expect(t.log.inRepo.filter((l) => l.startsWith('mergepr'))).toEqual(['mergepr cal #7 auto']);
        expect(t.plans.need(t.plan.id).mergeAll).toMatchObject({ auto: true });
        t.setPr({ ...t.prs.get('cal')!, state: 'MERGED' }, 'cal');
        await t.work.pilot.pollPrs();
        await tick(10);
        expect(t.log.inRepo.filter((l) => l.startsWith('mergepr'))).toEqual(['mergepr cal #7 auto', 'mergepr desk #8 auto']);
        expect(t.plans.need(t.plan.id).prs?.desk?.autoMerge).toBe(true);
        expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
      });

      it('a PR closed in one repo is shown on that repo, and Merge All stops there', async () => {
        const t = await shipping();
        await t.work.openPr(t.plan.id);
        t.setPr({ ...t.prs.get('desk')!, state: 'CLOSED' }, 'desk');
        await t.work.pilot.pollPrs();
        const plan = t.plans.need(t.plan.id);
        expect(plan.prs?.desk?.state).toBe('CLOSED');
        expect(plan.prs?.cal?.state).toBe('OPEN');
        expect(t.said()).toContain('calendar-desktop’s pull request bob/desk#8 was closed without merging: its tasks stay merged into the plan');
        await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/Merge All stopped at calendar-desktop \(calendar-api merged before it\): Pull request bob\/desk#8 was closed on GitHub/);
        expect(t.log.inRepo.some((l) => l.startsWith('mergepr api'))).toBe(false);
      });

      it('Resolve Conflicts brings main into the conflicting repo’s plan branch only', async () => {
        const t = await shipping();
        await t.work.openPr(t.plan.id);
        t.setPr({ ...t.prs.get('desk')!, conflicts: true }, 'desk');
        await t.work.pilot.pollPrs();
        t.log.inRepo.length = 0;
        await t.work.bringInMain(t.plan.id);
        expect(t.log.inRepo.filter((l) => l.startsWith('merge '))).toEqual(['merge desk plan/invites ← origin/main']);
        expect(t.said()).toContain('merged origin/main into plan/invites in calendar-desktop');
      });

      it('merging here does each repo in order, and the plan is Done after the last', async () => {
        const t = await shipping();
        await t.work.mergeLocal(t.plan.id);
        expect(t.log.inRepo.filter((l) => l.startsWith('mergelocal'))).toEqual(['mergelocal cal', 'mergelocal desk', 'mergelocal api']);
        expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'local' });
        expect(t.issue('Invite UI').status).toBe('done');
      });
    });

    it('a plan of one repo keeps only `branch` (no branches), every step in its repo', async () => {
      const t = await running();
      await t.passSafe();
      expect(t.plans.need(t.plan.id).branches).toBeUndefined();
      expect(t.log.inRepo.length).toBeGreaterThan(2);
      expect(t.log.inRepo.every((l) => l.split(' ')[1] === 'api')).toBe(true);
      expect(planBranchFor(t.plans.need(t.plan.id), 'api')).toBe('plan/payments');
      expect(planBranchFor(t.plans.need(t.plan.id), 'cal')).toBeUndefined();
    });
  });
});

describe('a milestone waiting for a free place under the plan’s limit is queued, not stuck', () => {
  it('the plan’s limit is full: nothing goes quiet, nothing is left to you, and it starts once a place frees up', async () => {
    let clock = 1_000_000;
    const t = setup({ rescueMs: 3 * 60_000, now: () => clock });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'autopilot' }, t.claude);
    t.plans.setMaxParallel(plan.id, 1, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write({
      title: 'Two at once',
      goal: 'Both',
      milestones: [
        { id: 'a', title: 'A', criteria: ['A works'], dependsOn: [], tasks: [{ id: 'a1', title: 'A one' }] },
        { id: 'b', title: 'B', criteria: ['B works'], dependsOn: [], tasks: [{ id: 'b1', title: 'B one' }] },
      ],
    } as BodyInput);
    t.work.approve(plan.id);
    await tick(5);
    expect(t.made).toHaveLength(1);
    // Long enough for every rung of the rescue ladder, were B counted as stalled.
    for (let i = 0; i < 20; i++) {
      clock += 60_000;
      t.work.pilot.tick();
      await tick(3);
    }
    const said = t.plans.need(plan.id).activity.map((a) => a.text);
    expect(said.some((x) => x.includes('“B”') && x.includes('went quiet'))).toBe(false);
    // A's Claude never does anything here, so A may be moved along (and left to you); B never is.
    expect(said.some((x) => x.startsWith('Stuck:') && x.includes('“B”'))).toBe(false);
    expect(t.plans.need(plan.id).rescue?.['b']).toBeUndefined();
    // A's work done: its place frees up, and B starts.
    const a = t.plans.need(plan.id).body!.milestones.find((m) => m.id === 'a')!;
    for (const x of a.tasks) t.board.update(x.issueId!, { status: 'in_review' }, t.claude);
    clock += 60_000;
    t.work.pilot.tick();
    await tick(5);
    expect(t.made).toHaveLength(2);
    t.work.stop();
  });
});

describe('soak: a long plan on Autopilot reaches the end by itself, with Claudes that misbehave (BLG-473)', () => {
  // Five milestones, two side by side at the start, each with two or three tasks.
  const LONG: BodyInput = {
    title: 'Long run',
    goal: 'Ship it all',
    milestones: [
      { id: 'a', title: 'A', criteria: ['A works'], dependsOn: [], tasks: [{ id: 'a1', title: 'A one' }, { id: 'a2', title: 'A two', blockedBy: ['a1'] }] },
      { id: 'b', title: 'B', criteria: ['B works'], dependsOn: [], tasks: [{ id: 'b1', title: 'B one' }, { id: 'b2', title: 'B two' }] },
      { id: 'c', title: 'C', criteria: ['C works'], dependsOn: ['a'], tasks: [{ id: 'c1', title: 'C one' }, { id: 'c2', title: 'C two' }, { id: 'c3', title: 'C three', blockedBy: ['c1'] }] },
      { id: 'd', title: 'D', criteria: ['D works'], dependsOn: ['b', 'c'], tasks: [{ id: 'd1', title: 'D one' }, { id: 'd2', title: 'D two' }] },
      { id: 'e', title: 'E', criteria: ['E works'], dependsOn: ['d'], tasks: [{ id: 'e1', title: 'E one' }, { id: 'e2', title: 'E two' }] },
    ],
  } as BodyInput;

  /** The same plan in two repos (BLG-14): B and D in calendar-api, D building on A's C, E spanning both. */
  const ACROSS: BodyInput = { ...LONG, milestones: LONG.milestones.map((m) => ({ ...m, ...(m.id === 'b' || m.id === 'd' ? { repos: ['cal'] } : m.id === 'e' ? { repos: ['cal', 'api'] } : {}) })) } as BodyInput;

  /** A git where every merge goes in: each step with its repo. */
  const okGit = () => {
    const steps: string[] = [];
    const git: PlanGit = {
      ensureBranch: async (p, b) => (steps.push(`ensure ${p} ${b}`), { made: true }),
      mergeInto: async (p, into, branches) => (steps.push(`merge ${p} ${into} ← ${branches.join(' ')}`), { ok: true, branch: into }),
      inMain: async () => false,
      retire: async (p, _ws, branch) => void steps.push(`retire ${p} ${branch ?? '-'}`),
      findPr: async () => undefined,
      openPr: async () => {
        throw new Error('no');
      },
      push: async () => undefined,
      mainRef: async () => 'origin/main',
      mergePr: async () => undefined,
      mergeLocal: async () => ({ ok: true }),
      editPrBody: async () => undefined,
    };
    return { git, steps };
  };

  it('Claudes that stop after one task or never answer, checks without a verdict, and a restart: it still gets there, never left to you', async () => {
    await soak(LONG);
  });

  it('across two repos with plan branches: milestones run in their repos, a spanning one in both, and it still gets there', async () => {
    const g = okGit();
    const t = await soak(ACROSS, { git: g.git, repos: ['api', 'cal'] });
    const done = t.plans.need(t.planId);
    expect(done.branches).toEqual({ api: 'plan/long-run', cal: 'plan/long-run' });
    const repoOf = (id: string) => t.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id)?.projectId;
    expect(['a', 'b', 'c', 'd', 'e'].map((m) => repoOf(done.runs[m]!.agent!.worktree))).toEqual(['api', 'cal', 'api', 'cal', 'cal']);
    expect(done.runs.e!.agent!.along?.map((a) => a.projectId)).toEqual(['api']);
    // Each milestone merged into its own repo's branch only; E into both.
    const merges = g.steps.filter((s) => s.startsWith('merge'));
    expect(merges.some((s) => s.startsWith('merge cal') && s.includes(t.issue('B one').branch!))).toBe(true);
    expect(merges.some((s) => s.startsWith('merge api') && s.includes(t.issue('B one').branch!))).toBe(false);
    expect(merges.some((s) => s.startsWith('merge api') && s.includes(done.runs.e!.agent!.along![0]!.branch!))).toBe(true);
  });

  async function soak(body: BodyInput, opts: { git?: PlanGit; repos?: readonly string[] } = {}) {
    // A minute passes between looks; a milestone quiet for three is moved along.
    let clock = 1_000_000;
    const t = setup({ rescueMs: 3 * 60_000, now: () => clock, ...(opts.git ? { git: opts.git } : {}) });
    if (opts.repos) t.store.dispatch({ type: 'projects', projects: [...t.store.getState().projects, project('cal', 'calendar-api')] });
    const plan = t.plans.create({ projectId: 'api', ...(opts.repos ? { repos: opts.repos } : {}), home: 'ws:main', autonomy: 'autopilot' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(body);
    let work = t.work;
    work.approve(plan.id);
    await tick(5);

    const sentTo = new Map<string, number>();
    // C's Claude never answers; D's checker never records a verdict.
    const deaf = new Set(['c']);
    const deafChecker = new Set(['d']);
    const checksOf = new Map<string, number>();
    let seen = 0;
    /** The fake Claudes answer what Beluga asked since they last looked, badly the first time. */
    const answer = (): void => {
      for (; seen < t.asked.length; seen++) {
        const { prompt, channel } = t.asked[seen]!;
        const now = t.plans.need(plan.id);
        const milestoneOf = Object.entries(now.runs).find(([, r]) => r?.agent && `ws:${r.agent.worktree}` === channel)?.[0];
        const checking = Object.entries(now.runs).find(([, r]) => r?.checker && `ws:${r.checker}` === channel)?.[0];
        const finish = (id: string, all: boolean): void => {
          const tasks = now.body!.milestones.find((m) => m.id === id)!.tasks.map((x) => t.board.need(x.issueId!)).filter((i) => i.status !== 'in_review' && i.status !== 'done' && i.status !== 'canceled');
          for (const i of all ? tasks : tasks.slice(0, 1)) t.board.update(i.id, { status: 'in_review' }, t.claude);
        };
        if (milestoneOf && deaf.has(milestoneOf)) {
          // This milestone's Claude never answers.
        } else if (milestoneOf) {
          // A milestone's Claude: the first time it does one task and stops; after that, all of them.
          const n = (sentTo.get(milestoneOf) ?? 0) + 1;
          sentTo.set(milestoneOf, n);
          finish(milestoneOf, n > 1);
        } else if (checking) {
          // A checker: its first turn ends without a verdict; the next one passes it.
          const n = (checksOf.get(checking) ?? 0) + 1;
          checksOf.set(checking, n);
          if (n > 1 && !deafChecker.has(checking)) work.forRun(channel, 'p-me')!.tools!.gate(checking, 'pass', 'Checked: works.');
        } else if (channel === 'ws:main' && prompt.includes('The plan has gone quiet')) {
          // The head Claude, asked to decide: it does what's stuck itself (the work, or the check).
          const about = prompt.split('\n')[0]!;
          for (const m of now.body!.milestones) {
            if (!about.includes(`“${m.title}”`)) continue;
            if (about.includes('the check of')) work.forRun('ws:main', 'p-me')!.tools!.gate(m.id, 'pass', 'Checked it myself.');
            else finish(m.id, true);
          }
        }
      }
    };

    for (let i = 0; i < 600 && t.plans.need(plan.id).status !== 'done'; i++) {
      answer();
      // A restart partway: everything Beluga kept in memory is gone, the plan and the board stay.
      if (i === 40) {
        work.stop();
        work = new PlansWork({ store: t.store, plans: t.plans, board: t.boardWork, controller: t.controller, askClaude: (prompt, channel, echo) => `ask-${t.asked.push({ prompt, channel, echo })}`, intend: () => undefined, delayMs: 0, rescueMs: 3 * 60_000, now: () => clock, ...(opts.git ? { git: opts.git } : {}) });
      }
      clock += 60_000;
      work.pilot.tick();
      await tick(3);
    }
    work.stop();
    const done = t.plans.need(plan.id);
    expect(done.status).toBe('done');
    expect(Object.values(done.runs).every((r) => r?.passedAt)).toBe(true);
    // It had to be moved along, and was never left to you.
    expect(done.activity.some((a) => a.text.includes(' went quiet: '))).toBe(true);
    expect(done.activity.some((a) => a.text.startsWith('Stuck:'))).toBe(false);
    expect(Object.values(done.rescue ?? {}).some((r) => r.yours)).toBe(false);
    // Every rung was needed somewhere: sent on, woken, started over, asked again, a fresh checker, the head Claude.
    const said = done.activity.map((a) => a.text).join('\n');
    for (const rung of ['sent the Claude doing', 'woke ', 'started it again', 'asked for the check of', 'to a fresh checker', 'asked the plan’s Claude to decide']) expect(said).toContain(rung);
    // Its epics followed it: every milestone's is In Review (merged into the plan with no branch here, then done once shipped).
    for (const id of Object.values(done.epics!.milestones)) expect(['in_review', 'in_plan', 'done']).toContain(t.board.need(id).status);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    return { ...t, planId: plan.id, issue };
  }
});

describe('a plan across several repos (BLG-10)', () => {
  const multiSetup = () => {
    const t = setup();
    t.store.dispatch({ type: 'projects', projects: [...t.store.getState().projects, project('cal', 'calendar-api'), project('desk', 'calendar-desktop')] });
    return t;
  };

  it('plans.create with projectIds keeps them, primary first, once', async () => {
    const t = multiSetup();
    const plan = await t.work.create({ projectId: 'api', projectIds: ['api', 'cal', 'desk', 'cal'], goal: 'One feature everywhere' });
    expect(plan.projectId).toBe('api');
    expect(plan.repos).toEqual(['api', 'cal', 'desk']);
    expect(t.plans.need(plan.id).repos).toEqual(['api', 'cal', 'desk']);
  });

  it('one project, or none extra, stays a plain single-repo plan', async () => {
    const t = multiSetup();
    expect('repos' in (await t.work.create({ projectId: 'api', goal: 'Solo' }))).toBe(false);
    expect('repos' in (await t.work.create({ projectId: 'api', projectIds: ['api'], goal: 'Solo' }))).toBe(false);
  });

  it('refuses projects that aren’t on this Mac, before starting a conversation', async () => {
    const t = multiSetup();
    const chats = (): number => t.store.getState().projects.flatMap((p) => p.workspaces).length;
    const before = chats();
    await expect(t.work.create({ projectId: 'api', projectIds: ['cal', 'friend-repo'], goal: 'Nope' })).rejects.toThrow(/only cover projects on this (?:Mac|PC|computer): "friend-repo" isn't one of them/);
    expect(chats()).toBe(before);
    expect(t.plans.list()).toHaveLength(0);
  });

  it('drafts of a multi-repo plan may name its repos, and only those', async () => {
    const t = multiSetup();
    const plan = await t.work.create({ projectId: 'api', projectIds: ['cal'], goal: 'Two repos' });
    const drafted = t.plans.writeDraft(plan.id, { title: 'Two repos', goal: 'g', milestones: [{ title: 'Calendar', repos: ['cal'], tasks: [{ title: 'Do it' }] }] }, t.claude);
    expect(drafted.draft!.milestones[0]!.repos).toEqual(['cal']);
    expect(() => t.plans.writeDraft(plan.id, { title: 'Two repos', goal: 'g', milestones: [{ title: 'Desktop', repos: ['desk'] }] }, t.claude)).toThrow(/isn't one of this plan's repos/);
  });
});

describe('approving a plan across repos onto its repos’ boards (BLG-12, BLG-34)', () => {
  const roots = ['/tmp/bob-api', '/tmp/calendar-api', '/tmp/calendar-desktop'];
  const multiSetup = (groups?: ReadonlyArray<{ name: string; projects: readonly string[] }>) => {
    const t = setup();
    t.store.dispatch({ type: 'projects', projects: [...t.store.getState().projects, project('cal', 'calendar-api'), project('desk', 'calendar-desktop')], ...(groups ? { groups } : {}) });
    return t;
  };
  const BODY: BodyInput = {
    title: 'Invites with transcripts',
    goal: 'One feature across three repos',
    milestones: [
      { id: 'contract', title: 'Invite API', repos: ['cal'], tasks: [{ id: 'schema', title: 'Invite schema' }] },
      { id: 'transcribe', title: 'Transcripts', tasks: [{ id: 'hook', title: 'Transcript hook' }] },
      { id: 'desktop', title: 'Desktop invites', repos: ['desk'], dependsOn: ['contract'], tasks: [{ id: 'ui', title: 'Invite UI', blockedBy: ['schema'] }] },
    ],
  };
  const approve3 = async (t: ReturnType<typeof multiSetup>) => {
    const plan = await t.work.create({ projectId: 'api', projectIds: ['cal', 'desk'], goal: 'Invites' });
    t.plans.writeDraft(plan.id, BODY, t.claude);
    return t.work.approve(plan.id);
  };
  const issueOf = (t: ReturnType<typeof multiSetup>, plan: ReturnType<typeof t.plans.need>, task: string) => t.board.need(plan.body!.milestones.flatMap((m) => m.tasks).find((x) => x.id === task)!.issueId!);

  it('a plan of three repos puts each task on its own repo’s board, the plan’s epic in each repo (BLG-34)', async () => {
    const t = multiSetup();
    const plan = await approve3(t);
    expect(plan.board).toBeUndefined();
    expect(Object.keys(t.board.state().projects).some((id) => id.startsWith('board_'))).toBe(false);
    expect(['schema', 'hook', 'ui'].map((id) => issueOf(t, plan, id).projectId)).toEqual(['cal', 'api', 'desk']);
    expect(['schema', 'hook', 'ui'].map((id) => boardOf(issueOf(t, plan, id)))).toEqual(['cal', 'api', 'desk']);
    expect(isVisiting(issueOf(t, plan, 'schema'), 'cal')).toBe(false);
    expect(showsOn(issueOf(t, plan, 'ui'), 'cal')).toBe(false);
    expect(issueOf(t, plan, 'ui').blockedBy).toEqual([issueOf(t, plan, 'schema').id]);
    const epics = plan.epics!;
    expect(t.board.need(epics.plan).projectId).toBe('api');
    expect(Object.keys(epics.repos!).sort()).toEqual(['cal', 'desk']);
    expect(boardOf(t.board.need(epics.repos!.cal!))).toBe('cal');
    expect(['contract', 'transcribe', 'desktop'].map((m) => t.board.need(epics.milestones[m]!).projectId)).toEqual(['cal', 'api', 'desk']);
    expect(t.board.need(epics.milestones.contract!).parent).toBe(epics.repos!.cal);
    expect(t.board.need(epics.milestones.transcribe!).parent).toBe(epics.plan);
    expect(issueOf(t, plan, 'schema').parent).toBe(epics.milestones.contract);
  });

  it('a plan that kept a board of its own (BLG-12) stays on it while it covers the plan’s repos, else lets it go', async () => {
    const t = multiSetup([{ name: 'Calendar', projects: roots }]);
    const made = t.board.createBoard({ name: 'Calendar', repos: ['desk', 'api', 'cal'] });
    const plan = await t.work.create({ projectId: 'api', projectIds: ['cal', 'desk'], goal: 'Invites' });
    t.plans.setBoard(plan.id, made);
    t.plans.writeDraft(plan.id, BODY, t.claude);
    const kept = t.work.approve(plan.id);
    expect(kept.board).toBe(made);
    for (const id of ['schema', 'hook', 'ui']) expect(boardOf(issueOf(t, kept, id))).toBe(made);
    expect(kept.epics!.repos).toBeUndefined();
    expect(boardOf(t.board.need(kept.epics!.plan))).toBe(made);
    const u = multiSetup();
    const narrow = u.board.createBoard({ name: 'Mine', repos: ['api', 'cal'] });
    const other = await u.work.create({ projectId: 'api', projectIds: ['cal', 'desk'], goal: 'Invites' });
    u.plans.setBoard(other.id, narrow);
    u.plans.writeDraft(other.id, BODY, u.claude);
    expect(u.work.approve(other.id).board).toBeUndefined();
  });

  it('a task not started follows its milestone to another repo: made again on that repo’s board', async () => {
    const t = multiSetup();
    const plan = await approve3(t);
    const was = issueOf(t, plan, 'hook');
    t.plans.editDraft(plan.id, [{ op: 'update_milestone', id: 'transcribe', repos: ['desk'] }], t.claude);
    const again = t.work.approve(plan.id);
    const now = issueOf(t, again, 'hook');
    expect(now.id).not.toBe(was.id);
    expect([now.projectId, boardOf(now)]).toEqual(['desk', 'desk']);
    expect(t.board.need(was.id).status).toBe('canceled');
    expect(t.board.need(was.id).plan).toBeUndefined();
    const epic = t.board.need(again.epics!.milestones.transcribe!);
    expect([epic.projectId, epic.parent]).toEqual(['desk', again.epics!.repos!.desk]);
    expect(now.parent).toBe(epic.id);
    expect(t.board.need(plan.epics!.milestones.transcribe!).status).toBe('canceled');
  });

  it('a single-repo plan approves as before: no board of its own, tasks on the repo’s board', async () => {
    const t = multiSetup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Solo' });
    t.plans.writeDraft(plan.id, { title: 'Solo', goal: 'g', milestones: [{ title: 'M', tasks: [{ id: 'a', title: 'A' }] }] }, t.claude);
    const done = t.work.approve(plan.id);
    expect(done.board).toBeUndefined();
    const issue = t.board.need(done.body!.milestones[0]!.tasks[0]!.issueId!);
    expect(issue.projectId).toBe('api');
    expect(issue.board).toBeUndefined();
    expect(Object.keys(t.board.state().projects).some((id) => id.startsWith('board_'))).toBe(false);
  });

  it('an existing plans.json without repos loads and approves unchanged', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'plans-old-'));
    const old = {
      id: 'pl_old',
      projectId: 'api',
      home: 'ws:main',
      status: 'draft',
      draft: { title: 'Old plan', goal: 'From before', milestones: [{ id: 'm', title: 'M', criteria: ['It works'], tasks: [{ id: 'a', title: 'A', acceptance: ['Done'], blockedBy: [] }, { id: 'b', title: 'B', acceptance: [], blockedBy: ['a'] }] }] },
      draftRev: 3,
      autonomy: 'step',
      maxParallel: 3,
      testsAt: 'milestone',
      paused: false,
      runs: {},
      activity: [],
      createdAt: 1,
      updatedAt: 1,
    };
    writeFileSync(path.join(dir, 'plans.json'), JSON.stringify({ version: 1, plans: [old] }));
    const t = setup({ dir });
    const loaded = t.plans.need('pl_old');
    expect(loaded.repos).toBeUndefined();
    expect(loaded.draft!.milestones[0]!.repos).toBeUndefined();
    const done = t.work.approve('pl_old');
    expect(done.board).toBeUndefined();
    const [a, b] = done.body!.milestones[0]!.tasks.map((x) => t.board.need(x.issueId!));
    expect([a!.projectId, b!.projectId]).toEqual(['api', 'api']);
    expect([a!.board, b!.board]).toEqual([undefined, undefined]);
    expect(b!.blockedBy).toEqual([a!.id]);
    expect(t.board.need(done.epics!.plan).projectId).toBe('api');
    t.work.stop();
  });
});

describe('a quiet check is a stall like any other, and a person’s decision settles it (BLG-1598)', () => {
  const ONE: BodyInput = {
    title: 'One check',
    goal: 'Check it',
    milestones: [{ id: 'a', title: 'A', criteria: ['A works'], dependsOn: [], tasks: [{ id: 'a1', title: 'A one' }, { id: 'a2', title: 'Try A on the real device', assignee: 'me', blockedBy: ['a1'] }] }],
  } as BodyInput;

  /** A plan whose one milestone waits on its decision task; every look a minute later on the clock. */
  async function waiting() {
    let clock = 1_000_000;
    const t = setup({ rescueMs: 3 * 60_000, now: () => clock });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'autopilot' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(ONE);
    t.work.approve(plan.id);
    await tick(5);
    const [a1, a2] = t.plans.need(plan.id).body!.milestones[0]!.tasks;
    t.board.update(a1!.issueId!, { status: 'in_review' }, t.claude);
    const minutes = async (n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        clock += 60_000;
        t.work.pilot.tick();
        await tick(3);
      }
    };
    const said = (): string[] => t.plans.need(plan.id).activity.map((e) => e.text);
    return { t, plan, a2: a2!, minutes, said };
  }

  it('waiting on your decision holds the ladder; once answered, a check nobody runs is asked again, then a fresh checker, then the head agent', async () => {
    const { t, plan, a2, minutes, said } = await waiting();
    await minutes(10);
    // Yours to answer: nothing goes quiet, nothing is moved along.
    expect(said().some((x) => x.includes('went quiet'))).toBe(false);
    expect(t.plans.need(plan.id).rescue?.['a']).toBeUndefined();

    // You answer it: the milestone is checked, and nothing of the check runs.
    const issue = t.board.need(a2.issueId!);
    t.plans.note(plan.id, 'finished', `${issue.key} decided: All six passed`, t.me);
    t.board.update(issue.id, { status: 'done' }, t.me);
    await minutes(1);
    const first = t.plans.need(plan.id).runs['a']?.checker;
    expect(first).toBeDefined();
    expect(t.plans.need(plan.id).runs['a']?.checkAsked).toBeDefined();

    await minutes(16);
    const text = said();
    const again = text.findIndex((x) => x.includes('asked for the check of “A” again'));
    const fresh = text.findIndex((x) => x.includes('gave the check of “A” to a fresh checker'));
    const head = text.findIndex((x) => x.includes('asked the plan’s Claude to decide'));
    expect(again).toBeGreaterThan(-1);
    expect(fresh).toBeGreaterThan(again);
    expect(head).toBeGreaterThan(fresh);
    expect(t.archived).toContain(first);
    expect(t.plans.need(plan.id).runs['a']?.checker).not.toBe(first);
    expect(t.asked.some((a) => a.channel === 'ws:main' && a.prompt.includes('The plan has gone quiet'))).toBe(true);
    // Past the head agent it's yours, said once in its conversation.
    expect(t.plans.need(plan.id).rescue?.['a']?.yours).toBe(true);
    t.work.stop();
  });

  it('the checker hears what the person decided, and Check Again starts the ladder over', async () => {
    const { t, plan, a2, minutes, said } = await waiting();
    const issue = t.board.need(a2.issueId!);
    t.plans.note(plan.id, 'finished', `${issue.key} decided: All six passed`, t.me);
    t.board.update(issue.id, { status: 'done' }, t.me);
    await minutes(1);
    const checker = `ws:${t.plans.need(plan.id).runs['a']!.checker}`;
    const check = t.asked.find((a) => a.channel === checker)!;
    expect(check.prompt).toContain(`${issue.key}, decided by ${t.me.kind === 'person' ? t.me.name : ''}: All six passed`);

    await minutes(20);
    expect(t.plans.need(plan.id).rescue?.['a']?.yours).toBe(true);
    const before = said().filter((x) => x.includes('went quiet')).length;
    // You ask for the check again: a new round, and if it goes quiet too, Beluga moves it from the bottom rung.
    t.work.recheck(plan.id, 'a');
    expect(t.plans.need(plan.id).rescue?.['a']).toBeUndefined();
    await minutes(5);
    const after = said().filter((x) => x.includes('went quiet'));
    expect(after.length).toBeGreaterThan(before);
    expect(after.at(-1)).toContain('asked for the check of “A” again');
    t.work.stop();
  });
});
