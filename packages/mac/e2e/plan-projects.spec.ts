import { expect, test, type Page } from './fixtures.js';
import { openPlansList, showChats } from './helpers.js';

/** Where a plan's work runs: New Plan for a new project or in none, and a task's own project. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page: Page) => page.locator('main');

test('a plan for a new project (BLG-37): Beluga makes its folder, and it drafts like any plan', async ({ page }) => {
  await page.goto('/');
  await openPlansList(page);
  await page.getByRole('button', { name: 'New Plan', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: /^Plan in / });
  await sheet.getByRole('combobox', { name: 'Project' }).click();
  await page.getByRole('option', { name: 'New project' }).click();
  await expect(page.getByRole('dialog', { name: 'New Plan' })).toBeVisible();
  const sheetNow = page.getByRole('dialog', { name: 'New Plan' });
  await expect(sheetNow.getByText('Beluga makes a new folder for it in your code folder')).toBeVisible();
  await sheetNow.getByLabel('Goal').fill('Plan a team offsite in Lisbon');
  await page.screenshot({ path: '../../.beluga/scratch/blg-37-new-plan-no-project.png' });
  await sheetNow.getByRole('button', { name: 'Plan with Your Agent' }).click();
  await expect(page.getByRole('button', { name: 'Approve Plan' }).first()).toBeVisible({ timeout: 30_000 });
  // Its own folder, added as a project, named from the goal.
  await expect(sidebar(page).getByText('plan-team-offsite-lisbon', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: '../../.beluga/scratch/blg-37-plan-no-project-drafted.png' });
});

test('a plan with no project: its conversation is one of your chats, no folder is made, and each task says where it runs', async ({ page }) => {
  await page.goto('/');
  await openPlansList(page);
  await page.getByRole('button', { name: 'New Plan', exact: true }).click();
  await page.getByRole('dialog').getByRole('combobox', { name: 'Project' }).click();
  await page.getByRole('option', { name: 'No project' }).click();
  const sheet = page.getByRole('dialog', { name: 'New Plan' });
  await sheet.getByLabel('Goal').fill('Rework the pricing everywhere');
  await sheet.getByRole('button', { name: 'Plan with Your Agent' }).click();
  await expect(page.getByRole('button', { name: 'Approve Plan' }).first()).toBeVisible({ timeout: 30_000 });
  await expect(sidebar(page).getByText('rework-pricing-everywhere')).toHaveCount(0);
  await main(page).getByRole('tablist', { name: 'Show' }).getByRole('tab', { name: 'List' }).click();
  await expect(main(page).locator('li').filter({ hasText: 'Endpoints' }).getByTitle('Runs in bob-api')).toBeVisible();
  await expect(main(page).getByRole('button', { name: 'Pick a project for this task' })).toHaveCount(1);
});

test('a plan’s task moves to another project from its menu, and says where it runs (BLG-1185)', async ({ page }) => {
  await page.goto('/');
  await showChats(page);
  await sidebar(page).getByRole('button', { name: 'Card checkout for launch', exact: true }).click();
  await main(page).getByRole('tablist', { name: 'Show' }).getByRole('tab', { name: 'List' }).click();
  // A task not started yet (the last milestone's).
  const row = main(page).locator('li').filter({ has: page.getByRole('button', { name: /^Refund button in the admin,/ }) }).last();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Runs In' }).click();
  await page.getByRole('menuitem', { name: 'landing' }).click();
  await expect(row.getByTitle('Runs in landing')).toBeVisible({ timeout: 10_000 });
  await main(page).screenshot({ path: '../../.beluga/scratch/blg-1185-task-project-chip.png' });
  // And back: the plan is in one project again, and no task says which.
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Runs In' }).click();
  await page.getByRole('menuitem', { name: 'bob-api' }).click();
  await expect(row.getByTitle('Runs in landing')).toHaveCount(0);
});
