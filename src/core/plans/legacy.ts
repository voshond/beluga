import {
  type MilestoneAlong,
  type MilestoneRun,
  type Plan,
  type PlanAlong,
  type PlanBody,
  type PlanMainMerge,
  type PlanMerge,
  type PlanMilestone,
  type PlanPr,
  type PlanPublished,
  type PlanShipped,
  filedUnder,
  milestoneRepos,
  planPlaces,
  planProjects,
} from './model.js';
import { NO_PROJECT } from './own-folder.js';

/**
 * How a plan was kept while it had a project of its own: `projectId`, its other repos beside it
 * (`repos`), each milestone in the ones it named (the first ran its tasks), and the pull requests and
 * the rest on the plan itself. Saved plans, plans of another computer and of an older Beluga are read
 * from that (fromLegacy), and every plan still carries those fields (withLegacy), so going back to an
 * older Beluga, or moving a plan to a computer that runs one, finds its plans. Nothing here reads them
 * otherwise. Browser-safe.
 */

type ByRepo<T> = Readonly<Record<string, T>>;

type LegacyFields = {
  readonly projectId?: string;
  readonly repos?: readonly string[];
  readonly pr?: PlanPr;
  readonly prs?: ByRepo<PlanPr>;
  /** One for the plan's project, or one per repo. */
  readonly published?: PlanPublished | ByRepo<PlanPublished>;
  readonly shippedIn?: ByRepo<PlanShipped>;
  readonly shippedBefore?: readonly number[];
  readonly mainMerge?: PlanMainMerge & { readonly projectId?: string };
};
type LegacyMilestone = PlanMilestone & { readonly repos?: readonly string[] };
type LegacyAlong = MilestoneAlong & { readonly projectId?: string };
type LegacyConflict = NonNullable<PlanMerge['conflict']> & { readonly projectId?: string };

/** A plan as saved or sent, whichever Beluga wrote it → as this one keeps it. Given one of its own, the same plan. */
export function fromLegacy(saved: Plan): Plan {
  const { projectId, repos, pr, prs, published, shippedIn, shippedBefore, mainMerge, ...kept } = saved as Plan & LegacyFields;
  const main = projectId && projectId !== NO_PROJECT ? projectId : undefined;
  const plan: Plan = { ...kept, ...work(kept, main) };
  const ours = plan.perRepo;
  // An approved task always ran somewhere. A draft's is asked about, unless it's from before that.
  const covered = main ? [...new Set([main, ...(repos ?? [])])] : [];
  const body = plan.body && fromBody(plan.body, main, covered, Boolean(ours));
  // A draft's milestones may be in a repo it only proposes.
  const proposed = (plan.draft?.repoChanges ?? []).flatMap((c) => (c.change === 'add' ? [c.repo] : []));
  const draft = plan.draft && fromBody(plan.draft, ours ? undefined : main, [...covered, ...proposed], Boolean(ours));
  if (!main) return { ...plan, ...(body ? { body } : {}), ...(draft ? { draft } : {}), perRepo: true };

  // An older Beluga writes these on the plan, whatever `along` says: they're the newer ones.
  const along: Record<string, PlanAlong> = { ...plan.along };
  const put = (project: string, there: PlanAlong): void => void (along[project] = { ...along[project], ...there });
  for (const [p, there] of Object.entries(prs ?? {})) put(p, { pr: there });
  if (pr) put(main, { pr });
  for (const [p, there] of Object.entries(publishedIn(published, main))) put(p, { published: there });
  for (const [p, shipped] of Object.entries(shippedIn ?? {})) put(p, { shipped });
  if (shippedBefore) put(main, { shippedBefore });
  if (mainMerge) {
    const { projectId: at, ...merge } = mainMerge;
    put(at ?? main, { mainMerge: merge });
  }
  const now: Plan = { ...plan, ...(body ? { body } : {}), ...(draft ? { draft } : {}), ...(Object.keys(along).length ? { along } : {}) };
  // In main as a whole: in each of its repos, also where only the plan said it.
  if (plan.shipped) for (const p of planProjects(now)) if (!along[p]?.shipped) put(p, { shipped: plan.shipped });
  if (ours) return { ...now, ...(Object.keys(along).length ? { along } : {}) };
  const picked = covered.filter((r) => r !== main && !planProjects(now).includes(r));
  return {
    ...now,
    ...(Object.keys(along).length ? { along } : {}),
    defaultProject: main,
    ...(picked.length ? { picked } : {}),
    // One made over several repos put each task on its own repo's board (BLG-34): they stay there.
    ...(body && !plan.board && covered.length < 2 ? { board: main } : {}),
    perRepo: true,
  };
}

/** The plan with what an older Beluga looks for on it, brought up to date. */
export function withLegacy(now: Plan): Plan {
  const { projectId: _p, repos: _r, pr: _pr, prs: _prs, published: _u, shippedIn: _s, shippedBefore: _b, mainMerge: _m, ...plan } = now as Plan & LegacyFields;
  const projectId = filedUnder(plan) ?? NO_PROJECT;
  const repos = [...new Set([projectId, ...planPlaces(plan)])];
  const several = repos.length > 1;
  const pick = <T>(of: (a: PlanAlong) => T | undefined): ByRepo<T> | undefined => {
    const all = Object.entries(plan.along ?? {}).flatMap(([p, a]) => {
      const value = of(a);
      return value === undefined ? [] : [[p, value] as const];
    });
    return all.length ? Object.fromEntries(all) : undefined;
  };
  const a = plan.along?.[projectId];
  const prs = several ? pick((x) => x.pr) : undefined;
  const shippedIn = several ? pick((x) => x.shipped) : undefined;
  const published = pick((x) => x.published);
  const merging = Object.entries(plan.along ?? {}).find(([, x]) => x.mainMerge);
  const fields: LegacyFields = {
    projectId,
    ...(several ? { repos } : {}),
    ...(a?.pr ? { pr: a.pr } : {}),
    ...(prs ? { prs } : {}),
    ...(published ? { published } : {}),
    ...(shippedIn ? { shippedIn } : {}),
    ...(a?.shippedBefore ? { shippedBefore: a.shippedBefore } : {}),
    ...(merging ? { mainMerge: { ...merging[1].mainMerge!, ...(several ? { projectId: merging[0] } : {}) } } : {}),
  };
  return {
    ...plan,
    ...(plan.body ? { body: toBody(plan, plan.body, projectId) } : {}),
    ...(plan.draft ? { draft: toBody(plan, plan.draft, projectId) } : {}),
    ...(plan.merging ? { merging: map(plan.merging, (m) => (m.conflict?.project ? { ...m, conflict: { ...m.conflict, projectId: m.conflict.project } as LegacyConflict } : m)) } : {}),
    runs: map(plan.runs, (r) => (r.agent?.along?.length ? withAlong(r, (x) => ({ ...x, projectId: x.project }) as LegacyAlong) : r)),
    ...fields,
  };
}

/** What an older Beluga named a repo by in a milestone's run and in a merge's conflict. */
function work(plan: Plan, main: string | undefined): Pick<Plan, 'runs'> & Partial<Pick<Plan, 'merging'>> {
  const runs = map(plan.runs ?? {}, (r) =>
    withAlong(r, (x) => {
      const { projectId, ...rest } = x as LegacyAlong;
      return { ...rest, project: rest.project ?? projectId ?? main ?? '' };
    }),
  );
  if (!plan.merging) return { runs };
  const merging = map(plan.merging, (m) => {
    if (!m.conflict) return m;
    const { projectId, ...conflict } = m.conflict as LegacyConflict;
    const project = conflict.project ?? projectId ?? main;
    return { ...m, conflict: { ...conflict, ...(project ? { project } : {}) } };
  });
  return { runs, merging };
}

const map = <T>(all: Readonly<Record<string, T>>, fn: (x: T) => T): Record<string, T> => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, fn(v)]));

const withAlong = (run: MilestoneRun, fn: (a: MilestoneAlong) => MilestoneAlong): MilestoneRun => (run.agent?.along?.length ? { ...run, agent: { ...run.agent, along: run.agent.along.map(fn) } } : run);

const isOne = (p: PlanPublished | ByRepo<PlanPublished>): p is PlanPublished => typeof (p as PlanPublished).at === 'number';
const publishedIn = (p: LegacyFields['published'], main: string): ByRepo<PlanPublished> => (!p ? {} : isOne(p) ? { [main]: p } : p);

/** `main`: where a task that says no project runs, when its milestone names no repo (none: it's asked about). */
function fromBody(body: PlanBody, main: string | undefined, covered: readonly string[], ours: boolean): PlanBody {
  return {
    ...body,
    milestones: body.milestones.map((m) => {
      const { repos, ...rest } = m as LegacyMilestone;
      const named = (repos ?? []).filter((r) => covered.includes(r));
      const at = main && (named[0] ?? main);
      const tasks = at ? m.tasks.map((t) => (t.project ? t : { ...t, project: at })) : m.tasks;
      if (ours) return { ...rest, tasks };
      const also = named.filter((r) => !tasks.some((t) => t.project === r));
      return { ...rest, tasks, ...(also.length ? { also } : {}) };
    }),
  };
}

/** Each milestone with every repo it works in, unless that's only the plan's one. */
function toBody(plan: Plan, body: PlanBody, projectId: string): PlanBody {
  return {
    ...body,
    milestones: body.milestones.map((m) => {
      const { repos: _r, ...rest } = m as LegacyMilestone;
      const repos = milestoneRepos(plan, rest);
      return repos.length && repos.some((r) => r !== projectId) ? ({ ...rest, repos } as LegacyMilestone) : rest;
    }),
  };
}
