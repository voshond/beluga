import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { needView } from '../src/companion/open-on-mac.js';
import { detectNotices } from '../src/core/notify.js';
import { type DomainState, type ToolboxSuggestion, initialState } from '../src/core/store.js';
import { ToolboxService } from '../src/core/toolbox/service.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Project, WorkspaceRecord } from '../src/workspaces/types.js';
import { reviewOf } from '../packages/mac/src/layout/waiting-model.js';

const ROOT = '/code/app';
const WT = '/wt/app-feature';

const record = (over: Partial<WorkspaceRecord>): WorkspaceRecord => ({ id: 'w1', projectRoot: ROOT, name: 'feature', path: WT, kind: 'worktree', createdAt: 1, ...over });

describe('ToolboxService worktree strays', () => {
  let home: string;
  let service: ToolboxService;

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'toolbox-strays-'));
    const store = new WorkspaceStore(path.join(home, 'home'));
    store.saveRecords([record({})]);
    service = new ToolboxService({ store });
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('maps a worktree folder to the project, and an unknown folder to itself', () => {
    expect(service.projectRootOf(WT)).toBe(ROOT);
    expect(service.projectRootOf('/elsewhere')).toBe('/elsewhere');
  });

  it('adoptStrays moves tools from a worktree key to the project, once per command', () => {
    service.create(WT, { name: 'Dup', command: 'npm test' });
    service.create(WT, { name: 'Lint', command: 'npm run lint' });
    service.create(ROOT, { name: 'Test', command: 'npm test' });
    expect(service.adoptStrays()).toBe(1);
    expect(service.listPersonal(WT)).toEqual([]);
    expect(service.listPersonal(ROOT).map((t) => t.command)).toEqual(['npm test', 'npm run lint']);
    expect(service.adoptStrays()).toBe(0);
  });
});

const project: Project = { id: 'p1', name: 'App', root: ROOT, base: 'origin/main', workspaces: [] };

const proposal = (extra: Partial<ToolboxSuggestion> = {}): ToolboxSuggestion => ({ id: 'propose-1', kind: 'propose', projectRoot: ROOT, name: 'Test', command: 'npx vitest run', askedAt: 1000, ...extra });

const stateWith = (suggestions: readonly ToolboxSuggestion[]): DomainState => ({ ...initialState('room'), projects: [project], toolboxSuggestions: suggestions });

describe('a proposed Toolbox tool on the phone and Mac', () => {
  it('opens the project', () => {
    expect(needView(stateWith([proposal()]), 'toolbox-propose:propose-1')).toEqual({ kind: 'project', id: 'p1' });
    expect(needView(stateWith([]), 'toolbox-propose:gone')).toBeUndefined();
  });

  it('raises a notice when a proposal is added, and not again for the same one', () => {
    const next = stateWith([proposal()]);
    const notices = detectNotices(stateWith([]), next);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: 'needsYou', need: 'toolbox-propose:propose-1', key: 'toolbox:propose-1:1000' });
    expect(detectNotices(next, { ...next, toolboxSuggestions: [...next.toolboxSuggestions] })).toEqual([]);
  });
});

describe('reviewOf', () => {
  it('gives the detail of a Toolbox request only', () => {
    expect(reviewOf({ id: 'toolbox-propose:x', detail: 'npm test' })).toBe('npm test');
    expect(reviewOf({ id: 'team:x', detail: 'npm test' })).toBeUndefined();
    expect(reviewOf({ id: 'toolbox-propose:x' })).toBeUndefined();
  });
});
