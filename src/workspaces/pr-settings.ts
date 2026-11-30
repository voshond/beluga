/**
 * A project's own pull request settings (Project Settings › Pull Requests): how its pull requests
 * merge and the description they're written in. Kept in Beluga per project, never in the repository;
 * they win over the global PR instructions and over any skill's format.
 */

export type MergeMethod = 'squash' | 'merge' | 'rebase';

const MERGE_HOW: Record<MergeMethod, string> = {
  squash: 'squash merge (`gh pr merge --squash`)',
  merge: 'a merge commit (`gh pr merge --merge`)',
  rebase: 'rebase and merge (`gh pr merge --rebase`)',
};

export type ProjectPrSettings = {
  readonly mergeMethod?: MergeMethod;
  readonly prTemplate?: string;
};

/** What a pull request your agent writes is told about the project's description template. */
export const prTemplateStep = (template: string): string =>
  `Write the pull request's description in exactly this format, this project's pull request template (Project Settings › Pull Requests). It replaces the description format above and any skill's format: keep its headings and order, fill in each part, and add no sections of your own.\n<pr_template>\n${template.trim()}\n</pr_template>`;

/** What your own runs in a project with PR settings are told ('' when it has none). */
export const buildPrSettingsAppend = (settings: ProjectPrSettings): string => {
  const merge = settings.mergeMethod ? `This project's pull requests merge with ${MERGE_HOW[settings.mergeMethod]}. Use that whenever you merge one here; never another way unless the owner asks for it.` : '';
  const template = settings.prTemplate?.trim() ? `When you open or edit a pull request here (gh pr create, gh pr edit), its description follows this project's template. It wins over any skill's or instruction's format: keep its headings and order, fill in each part, and add no sections of your own.\n<pr_template>\n${settings.prTemplate.trim()}\n</pr_template>` : '';
  if (!merge && !template) return '';
  return ['', "This project's pull request settings (Project Settings › Pull Requests, kept by Beluga):", ...[merge, template].filter(Boolean)].join('\n');
};
