import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { instructionPieces } from '../src/agent/run-instructions.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { Workbench } from '../src/core/workbench.js';
import { buildPrPrompt } from '../src/workspaces/pr.js';
import { buildPrSettingsAppend } from '../src/workspaces/pr-settings.js';
import { type ProjectScripts, resolveScripts } from '../src/workspaces/scripts.js';

let home: string;
let root: string;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'beluga-pr-settings-home-'));
  root = mkdtempSync(path.join(os.tmpdir(), 'platform-fe-'));
  vi.stubEnv('BELUGA_HOME', home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

const TEMPLATE = '## What\n\n## Why';
const ctx = { branch: 'beluga/fix', base: 'origin/main', project: 'platform-fe' };

describe('the PR prompt', () => {
  it("follows the project's template in place of the global format", () => {
    const prompt = buildPrPrompt({ ...ctx, template: TEMPLATE }, 'Open it.');
    expect(prompt).toContain("Write the pull request's description in exactly this format, this project's pull request template");
    expect(prompt).toContain(`<pr_template>\n${TEMPLATE}\n</pr_template>`);
  });

  it('with a review guide too, the checks go in the reply, not a section the template has no place for', () => {
    const prompt = buildPrPrompt({ ...ctx, template: TEMPLATE, reviewGuide: '/g/guide.md' }, 'Open it.');
    expect(prompt).toContain('check the work against this project');
    expect(prompt).not.toContain('add a "## Checked" section');
    expect(prompt).toContain('Report the checks you ran and their result in your reply');
  });

  it('stays as it was without a template', () => {
    expect(buildPrPrompt({ ...ctx, template: '  ' }, 'Open it.')).toBe('Open it.');
  });
});

describe('the brief for runs', () => {
  it('is empty without settings', () => {
    expect(buildPrSettingsAppend({})).toBe('');
  });

  it('names the merge method and the template', () => {
    const text = buildPrSettingsAppend({ mergeMethod: 'merge', prTemplate: TEMPLATE });
    expect(text).toContain('merge with a merge commit (`gh pr merge --merge`)');
    expect(text).toContain(`<pr_template>\n${TEMPLATE}\n</pr_template>`);
  });

  it('only the merge method, when there is no template', () => {
    const text = buildPrSettingsAppend({ mergeMethod: 'rebase' });
    expect(text).toContain('`gh pr merge --rebase`');
    expect(text).not.toContain('<pr_template>');
  });

  it('is listed in Built-in instructions', () => {
    const piece = instructionPieces('Mia').find((p) => p.id === 'pr-settings');
    expect(piece).toMatchObject({ label: 'Pull request settings', source: 'Project Settings › Pull Requests' });
    expect(piece?.text).toContain('<pr_template>');
  });
});

describe('stored per project', () => {
  it("the project's scripts carry them", () => {
    expect(resolveScripts(root, { mergeMethod: 'merge', prTemplate: ` ${TEMPLATE} ` })).toMatchObject({ mergeMethod: 'merge', prTemplate: TEMPLATE });
    expect(resolveScripts(root, {})).not.toHaveProperty('mergeMethod');
  });
});

describe('Workbench', () => {
  const bench = () => {
    const store = new Store(initialState('t', 'ask'));
    const w = { id: 'auth', name: 'auth', kind: 'worktree', branch: 'beluga/auth', path: path.join(root, 'wt'), projectId: 'p1', status: { changed: 0, ahead: 1, behind: 0, unpushed: 1 } };
    let yours: ProjectScripts = {};
    const manager = {
      list: [{ id: 'p1', name: 'platform-fe', root, base: 'origin/main', workspaces: [w] }],
      find: (id: string) => (id === w.id ? w : undefined),
      scripts: () => resolveScripts(root, yours),
      yourScripts: () => yours,
      setScripts: (_id: string, change: ProjectScripts) => void (yours = Object.fromEntries(Object.entries({ ...yours, ...change }).filter(([, v]) => v)) as ProjectScripts),
    };
    const asked: Array<{ prompt: string; channel: string }> = [];
    const wb = new Workbench({
      store,
      controller: { manager, open: () => undefined, refresh: async () => undefined } as unknown as WorkspaceController,
      notify: () => undefined,
      toast: () => undefined,
      intend: () => undefined,
      askClaude: (prompt, channel) => void asked.push({ prompt, channel }),
      setPrefs: () => undefined,
      hasGh: async () => true,
    });
    store.dispatch({ type: 'gh', ok: true });
    return { wb, asked, yours: () => yours };
  };

  it('saves the settings, and null or empty clears them', () => {
    const b = bench();
    b.wb.setPrSettings('p1', { mergeMethod: 'rebase', prTemplate: ` ${TEMPLATE} ` });
    expect(b.yours()).toEqual({ mergeMethod: 'rebase', prTemplate: TEMPLATE });
    b.wb.setPrSettings('p1', { prTemplate: '' });
    expect(b.yours()).toEqual({ mergeMethod: 'rebase' });
    b.wb.setPrSettings('p1', { mergeMethod: null });
    expect(b.yours()).toEqual({});
  });

  it("Create PR writes the description in the project's template", () => {
    const b = bench();
    b.wb.setPrSettings('p1', { prTemplate: TEMPLATE });
    b.wb.createPr('auth');
    expect(b.asked[0]!.prompt).toContain(`<pr_template>\n${TEMPLATE}\n</pr_template>`);
  });

  it("runs in the project's worktrees get the settings, and nothing without them", () => {
    const b = bench();
    expect(b.wb.prSettingsForRun('ws:auth')).toBeUndefined();
    b.wb.setPrSettings('p1', { mergeMethod: 'merge' });
    expect(b.wb.prSettingsForRun('ws:auth')).toContain('`gh pr merge --merge`');
  });
});
