import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectFileName } from '../../workspaces/scripts.js';
import { type Tool, type ToolDraft, type ToolPatch, paramProblem, substituteParams } from '../../workspaces/toolbox.js';
import type { WorkspaceStore } from '../../workspaces/store.js';
import type { Workbench } from '../workbench.js';
import { toolboxTermId } from '../../shared/terminal-keys.js';
import { readSshHosts } from '../ssh-hosts.js';
import type { PromptService } from '../prompts/service.js';
import { watchToolPrompts } from './prompts.js';

const toolCommandHash = (command: string): string => createHash('sha256').update(command.trim()).digest('hex').slice(0, 16);

export interface ToolboxDeps {
  readonly store: WorkspaceStore;
  readonly workbench?: Workbench;
  /** Where a run's `::beluga prompt` lines go (BLG-153). */
  readonly prompts?: PromptService;
}

export class ToolboxService {
  constructor(private readonly deps: ToolboxDeps) {}

  private get config() {
    return this.deps.store.loadConfig();
  }

  private save(patch: Parameters<WorkspaceStore['saveConfig']>[0]) {
    this.deps.store.saveConfig(patch);
  }

  listPersonal(projectRoot: string): readonly Tool[] {
    return this.config.toolbox?.[projectRoot] ?? [];
  }

  listTeam(projectRoot: string): readonly Tool[] {
    const name = projectFileName(projectRoot);
    const file = path.join(projectRoot, name);
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { tools?: Tool[] };
      if (Array.isArray(raw.tools)) return raw.tools;
    } catch {
      // no beluga.json or no tools array
    }
    return [];
  }

  list(projectRoot: string): readonly Tool[] {
    return [...this.listPersonal(projectRoot), ...this.listTeam(projectRoot)];
  }

  create(projectRoot: string, draft: ToolDraft): Tool {
    const source = draft.source ?? 'personal';
    const tool: Tool = {
      id: randomUUID(),
      name: draft.name.trim(),
      command: draft.command.trim(),
      ...(draft.params?.length ? { params: draft.params } : {}),
      source,
      ...(draft.createdBy ? { createdBy: draft.createdBy } : {}),
      createdAt: Date.now(),
    };

    if (source === 'team') {
      this.saveToProjectFile(projectRoot, tool, 'add');
    } else {
      const cfg = this.config;
      const existing = cfg.toolbox?.[projectRoot] ?? [];
      this.save({ ...cfg, toolbox: { ...(cfg.toolbox ?? {}), [projectRoot]: [...existing, tool] } });
    }

    return tool;
  }

  update(projectRoot: string, toolId: string, patch: ToolPatch): Tool {
    const personal = this.listPersonal(projectRoot);
    const pIdx = personal.findIndex((t) => t.id === toolId);

    if (pIdx !== -1) {
      const updated: Tool = { ...personal[pIdx]!, ...(patch.name !== undefined ? { name: patch.name.trim() } : {}), ...(patch.command !== undefined ? { command: patch.command.trim() } : {}), ...(patch.params !== undefined ? { params: patch.params } : {}), ...(patch.source !== undefined ? { source: patch.source } : {}) };
      if (patch.source === 'team') {
        const cfg = this.config;
        const remaining = personal.filter((t) => t.id !== toolId);
        this.save({ ...cfg, toolbox: { ...(cfg.toolbox ?? {}), [projectRoot]: remaining } });
        this.saveToProjectFile(projectRoot, { ...updated, source: 'team' }, 'add');
      } else {
        const newList = [...personal];
        newList[pIdx] = updated;
        const cfg = this.config;
        this.save({ ...cfg, toolbox: { ...(cfg.toolbox ?? {}), [projectRoot]: newList } });
      }
      return updated;
    }

    const team = this.listTeam(projectRoot);
    const tIdx = team.findIndex((t) => t.id === toolId);
    if (tIdx === -1) throw new Error(`Tool ${toolId} not found`);
    const updated: Tool = { ...team[tIdx]!, ...(patch.name !== undefined ? { name: patch.name.trim() } : {}), ...(patch.command !== undefined ? { command: patch.command.trim() } : {}), ...(patch.params !== undefined ? { params: patch.params } : {}), source: patch.source === 'personal' ? 'personal' : 'team' };

    if (patch.source === 'personal') {
      this.saveToProjectFile(projectRoot, team[tIdx]!, 'remove');
      const cfg = this.config;
      const existing = cfg.toolbox?.[projectRoot] ?? [];
      this.save({ ...cfg, toolbox: { ...(cfg.toolbox ?? {}), [projectRoot]: [...existing, { ...updated, source: 'personal' }] } });
    } else {
      this.saveToProjectFile(projectRoot, updated, 'replace');
    }
    return updated;
  }

  delete(projectRoot: string, toolId: string): void {
    const personal = this.listPersonal(projectRoot);
    if (personal.some((t) => t.id === toolId)) {
      const cfg = this.config;
      this.save({ ...cfg, toolbox: { ...(cfg.toolbox ?? {}), [projectRoot]: personal.filter((t) => t.id !== toolId) } });
      return;
    }
    const team = this.listTeam(projectRoot);
    const tool = team.find((t) => t.id === toolId);
    if (tool) this.saveToProjectFile(projectRoot, tool, 'remove');
  }

  isApproved(projectRoot: string, command: string): boolean {
    return Boolean(this.config.approvedTools?.[projectRoot]?.includes(toolCommandHash(command)));
  }

  approve(projectRoot: string, command: string): void {
    const cfg = this.config;
    const list = cfg.approvedTools?.[projectRoot] ?? [];
    const hash = toolCommandHash(command);
    this.save({ ...cfg, approvedTools: { ...(cfg.approvedTools ?? {}), [projectRoot]: [...new Set([...list, hash])].slice(-50) } });
  }

  run(projectRoot: string, projectId: string, toolId: string, params: Readonly<Record<string, string>> = {}): string {
    const tool = this.list(projectRoot).find((t) => t.id === toolId);
    if (!tool) throw new Error(`Tool ${toolId} not found`);

    if (tool.source === 'team' && !this.isApproved(projectRoot, tool.command)) {
      throw new Error('This tool comes from the repository and needs your approval before running. Approve it in the Toolbox settings.');
    }

    const problem = paramProblem(tool.command, tool.params, params);
    if (problem) throw new Error(problem);

    const command = substituteParams(tool.command, params);
    const termKey = toolboxTermId(projectId, toolId);

    if (!this.deps.workbench) throw new Error('No workbench available');

    const session = this.deps.workbench.runToolCommand(projectRoot, projectId, termKey, command, tool.name);
    if (session && this.deps.prompts) watchToolPrompts(session, this.deps.prompts, { termKey, tool: tool.name });
    return termKey;
  }

  sshHosts(): Promise<string[]> {
    return readSshHosts();
  }

  // ---- worktree strays

  /** The project a folder belongs to: a worktree's project, else the folder itself. */
  projectRootOf(dir: string): string {
    const record = this.deps.store.loadRecords().find((r) => r.path === dir && r.projectRoot !== dir);
    return record?.projectRoot ?? dir;
  }

  /**
   * Personal tools saved under a worktree's folder (an older version keyed them so) move to that
   * worktree's project, where the Toolbox lists them. Returns how many moved.
   */
  adoptStrays(): number {
    const cfg = this.config;
    const toolbox = { ...(cfg.toolbox ?? {}) };
    let moved = 0;
    let changed = false;
    for (const [key, tools] of Object.entries(toolbox)) {
      const root = this.projectRootOf(key);
      if (root === key) continue;
      const kept = toolbox[root] ?? [];
      const fresh = tools.filter((t, i) => !kept.some((k) => k.command === t.command) && tools.findIndex((o) => o.command === t.command) === i);
      toolbox[root] = [...kept, ...fresh];
      delete toolbox[key];
      moved += fresh.length;
      changed = true;
    }
    if (changed) this.save({ ...cfg, toolbox });
    return moved;
  }

  // ---- private helpers

  private saveToProjectFile(projectRoot: string, tool: Tool, action: 'add' | 'remove' | 'replace'): void {
    const name = projectFileName(projectRoot);
    const file = path.join(projectRoot, name);
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      // new file
    }
    const existing: Tool[] = Array.isArray(current.tools) ? (current.tools as Tool[]) : [];
    let updated: Tool[];
    if (action === 'add') {
      updated = [...existing, tool];
    } else if (action === 'remove') {
      updated = existing.filter((t) => t.id !== tool.id);
    } else {
      updated = existing.map((t) => (t.id === tool.id ? tool : t));
    }
    writeFileSync(file, `${JSON.stringify({ ...current, tools: updated }, null, 2)}\n`);
  }
}
