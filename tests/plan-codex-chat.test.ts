import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, describe, expect, it } from 'vitest';
import { createCodexBackend } from '../src/agent/runtime/codex/runner.js';
import { ToolHost } from '../src/agent/tool-host.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { planForHome } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { FakeCodex } from './fake-codex.js';
import { room } from './runtime-conformance.js';

/**
 * A Codex chat opens a plan and writes it: the runner's real mounts and `beluga mcp-serve` behind a
 * scripted `codex app-server` (no account), which starts the server it was given, as Codex does.
 */

const chatWs = { id: 'talk', projectId: 'api', name: 'Talk', path: '/tmp/talk', kind: 'chat', projectRoot: '/tmp/bob-api', createdAt: 0, external: false, askOnly: true, agent: { runtime: 'codex', label: 'Codex' } } as unknown as Workspace;
const project: Project = { id: 'api', name: 'bob-api', root: '/tmp/bob-api', base: 'main', workspaces: [chatWs] };

function setup() {
  const store = new Store(initialState('room', 'ask', { chatPlans: true }));
  store.dispatch({ type: 'projects', projects: [project] });
  const asked: Array<{ prompt: string; channel: string }> = [];
  const controller = { onWorktree: () => () => undefined } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null });
  const work = new PlansWork({ store, plans, board: boardWork, askClaude: (prompt, channel) => `ask-${asked.push({ prompt, channel })}`, intend: () => undefined, delayMs: 0, git: null });
  return { store, work, asked };
}

const ROOT = path.resolve(__dirname, '..');
const toolHost = new ToolHost({ command: process.execPath, args: ['--import', 'tsx', path.join(ROOT, 'src/cli.ts')] });
afterAll(() => toolHost.close());

describe('a plan from a Codex chat', () => {
  it('plan_open, then the follow-up turn’s plan_write, over the chat’s own agent', async () => {
    const t = setup();
    const codex = new FakeCodex();
    const inputs: Record<string, Record<string, unknown>> = {
      plan_open: {},
      plan_write: { title: 'Passkeys', goal: 'Everywhere', milestones: [{ title: 'M', criteria: ['c'], tasks: [{ id: 'server', title: 'Server' }, { id: 'client', title: 'Client' }] }] },
    };
    codex.mcpCall = async (server, tool) => {
      const { command, args, env } = ([...codex.sent('thread/start'), ...codex.sent('thread/resume')].at(-1)!.config as Record<string, { command: string; args: string[]; env: Record<string, string> }>)[`mcp_servers.${server}`]!;
      const client = new Client({ name: 'codex', version: '1' });
      await client.connect(new StdioClientTransport({ command, args, env: { ...(process.env as Record<string, string>), ...env }, cwd: ROOT, stderr: 'pipe' }));
      const answer = await client.callTool({ name: tool, arguments: inputs[tool]! }).finally(() => client.close());
      expect(answer.isError, JSON.stringify(answer.content)).toBeFalsy();
    };
    const backend = createCodexBackend({ cwd: ROOT, autoEdit: false, additionalDirectories: [], bridge: room, connect: codex.connect, toolHost });
    const chat = 'ws:talk';
    const turn = async (prompt: string): Promise<void> => {
      const { tools, brief } = t.work.forRun(chat, 'p-me')!;
      const input: AgentRunInput = { prompt, requesterName: 'kay', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal, onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true, ...(tools ? { planTools: tools } : {}), ...(brief ? { planBrief: brief } : {}) };
      await backend.run(input);
    };
    await turn('mcp beluga_plan/plan_open');
    // The turn that writes it goes to this same chat, so its own agent takes it.
    expect(t.asked.map((a) => a.channel)).toEqual([chat]);
    await turn('mcp beluga_plan/plan_write');
    expect(codex.refused).toEqual([]);
    const plan = planForHome(t.store.getState().plans, chat)!;
    expect(plan.draft?.milestones[0]?.tasks.map((x) => x.id)).toEqual(['server', 'client']);
    expect(plan.projectId).toBe('api');
    expect(t.work.approve(plan.id).status).toBe('active');
  }, 60_000);
});
