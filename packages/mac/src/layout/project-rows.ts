import { type Plan, planRepos } from '../../../../src/core/plans/model.js';
import { isPlanOwned } from '../../../../src/core/plans/owner.js';
import { rowHolders } from '../../../../src/core/threads/holder.js';
import { laterUntil } from '../../../../src/core/triage/facts.js';
import { isRunCopy, worktreeOrigin } from '../../../../src/workspaces/origin.js';
import type { Project, Workspace } from '../../../../src/workspaces/types.js';
import { isAgentWorktree } from '../claude-code/subagents-model.js';
import { laterOf, notLater } from './later-model.js';
import { type NestSource, guestsOf, hasOwnRow, nestingOf } from './nesting.js';
import { isOutside } from './outside-model.js';

/** What is under an unfolded project, besides its plans, its loose sub-agents and other computers' work. */
export interface ProjectRows {
  /** Everything here with a row of its own somewhere: its main folder and its plans' chats too. */
  readonly live: readonly Workspace[];
  /** Its worktrees and chats, and the chats from elsewhere that work only here. */
  readonly own: readonly Workspace[];
  /** Worktrees made outside Beluga. */
  readonly outside: readonly Workspace[];
  /** Put off till later, soonest reminder first. */
  readonly later: readonly Workspace[];
}

/** A project's rows with its guests among its own chats, newest first (as src/workspaces/manager.ts orders them: worktrees, then chats). */
function withGuests(own: readonly Workspace[], guests: readonly Workspace[]): readonly Workspace[] {
  if (!guests.length) return own;
  const chats = [...own.filter((w) => w.kind === 'chat'), ...guests].sort((a, b) => b.createdAt - a.createdAt);
  return [...own.filter((w) => w.kind !== 'chat'), ...chats];
}

/**
 * The rows under a project. The tree draws these and its fold arrow asks hasRows of the same ones, so
 * an arrow never unfolds to nothing. A plan is one row: its conversation and its tasks' worktrees are
 * reached from the plan. A finished plan's conversation shows only while you're in it (`here`).
 * Pure (tests/mac-project-rows.test.ts).
 */
export function projectRows(state: NestSource, p: Project, { here, shows = () => true }: { readonly here?: string | undefined; readonly shows?: (channel: string) => boolean } = {}): ProjectRows {
  const holders = rowHolders(state);
  const nesting = nestingOf(state);
  // A guest has a row here by being one: only the project's own workspaces are asked whether they have one.
  const live = withGuests(p.workspaces.filter((w) => !w.archived && !holders.has(w.id) && hasOwnRow(nesting, w.id, shows)), guestsOf(state, p.id));
  const homes = new Set(state.plans.plans.map((x) => x.home));
  const putOff = new Map(live.flatMap((w) => {
    const until = laterUntil(state, `ws:${w.id}`);
    return until === undefined ? [] : [[w.id, until] as const];
  }));
  const listed = live.filter((w) => w.kind !== 'main' && shows(`ws:${w.id}`));
  const now = listed.filter((w) => notLater(putOff, w));
  return {
    live,
    // Not the main checkout (work happens in worktrees); questions asked in its folder stay, as chats.
    own: now.filter((w) => !isRunCopy(w) && worktreeOrigin(w) === 'beluga' && !isPlanOwned(state, w.id) && (!homes.has(`ws:${w.id}`) || w.id === here)),
    // Sub-agents' own worktrees aren't yours: they show as the agent (see SubAgents.tsx).
    outside: now.filter((w) => isOutside(w) && !isAgentWorktree(w)),
    later: laterOf(putOff, listed.filter((w) => !isPlanOwned(state, w.id) && !homes.has(`ws:${w.id}`))),
  };
}

export const hasRows = (rows: ProjectRows): boolean => rows.own.length + rows.outside.length + rows.later.length > 0;

/**
 * Where a plan's row goes: under the group holding every one of its repos (a plan across repos),
 * else under its primary project (BLG-20).
 */
export function planPlace(plan: Pick<Plan, 'projectId' | 'repos'>, groups: ReadonlyArray<{ readonly name: string; readonly projects: readonly Pick<Project, 'id'>[] }>): { readonly group: string } | { readonly project: string } {
  const repos = planRepos(plan);
  const home = repos.length > 1 ? groups.find((g) => repos.every((r) => g.projects.some((p) => p.id === r))) : undefined;
  return home ? { group: home.name } : { project: plan.projectId };
}
