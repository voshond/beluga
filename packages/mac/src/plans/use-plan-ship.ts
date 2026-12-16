import { type Plan, isMultiRepo, planPrFor } from '@beluga/core/plans/model.js';
import type { IconName } from '../components/Icon.js';
import { openSheet } from '../lib/sheets.js';
import { whileBusy } from '../lib/ws-busy.js';
import { shipAction } from './plans-model.js';
import { usePlanActions, usePlanDone } from './use-plans.js';

/** The plan's next step to main, as the toolbar's main button of its home worktree. */
export interface PlanShipButton {
  readonly label: string;
  readonly hint: string;
  readonly icon: IconName;
  readonly run: () => void;
}

/**
 * A done plan's way to main from its home worktree's toolbar (the same step its page offers, see
 * plans-model.ts shipAction). Open PR, Merge and Merge into Main run here; what needs a look first
 * (conflicts, checks still running, the project's own last step) opens the plan's page.
 */
export function usePlanShip(plan: Plan | undefined, wsId: string): PlanShipButton | undefined {
  const { api, act, open } = usePlanActions();
  const doneIn = usePlanDone(plan?.projectId);
  if (!plan?.branch) return undefined;
  const branch = plan.branch;
  const several = isMultiRepo(plan);
  const all = `${branch}: every milestone’s work`;
  const busy = (run: () => Promise<unknown>, done: string): void => void whileBusy(wsId, () => act(run, done));
  const openPlan: PlanShipButton = { label: 'Open Plan', hint: `The plan’s next step to main is on its page (${branch})`, icon: 'flag', run: () => open(plan.id) };
  // A plan across repos has a pull request per repo: its page says which is next.
  if (several) return openPlan;
  switch (shipAction(plan, planPrFor(plan, plan.projectId), doneIn).kind) {
    case 'open':
      return { label: 'Open Plan PR', hint: `One pull request of ${all}`, icon: 'pr', run: () => busy(() => api.openPr(plan.id), 'Opened the plan’s pull request') };
    case 'merge':
      return { label: 'Merge Plan', hint: `Merges ${all}, into main on GitHub`, icon: 'merge', run: () => busy(() => api.mergePr(plan.id), 'Merged: the plan’s tasks are Done') };
    case 'local':
      return {
        label: 'Merge Plan into Main',
        hint: `Merges ${all}, into main here`,
        icon: 'merge',
        run: () =>
          openSheet({
            kind: 'confirm',
            title: `Merge ${branch} into main here?`,
            message: `The main folder must be on main with no uncommitted changes. The plan’s tasks go to Done.`,
            confirm: 'Merge',
            run: () => busy(() => api.mergeLocal(plan.id), 'Merged into main: the plan’s tasks are Done'),
          }),
      };
    default:
      return openPlan;
  }
}
