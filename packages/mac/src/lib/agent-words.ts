import { type AgentRef, defaultAgentOf } from '@beluga/protocol.js';
import { agentBadge, agentLabel, agentName } from '@beluga/shared/agent-label.js';
import { workspaceHarness } from '@beluga/ui/thread-tree.js';
import { useApp } from './beluga';

/**
 * The words the Mac app says for agents (BLG-436): your own agent by its name ("Claude",
 * "Codex"), someone else's as "bob's Codex". Nothing on screen writes "Claude" itself, except
 * where the Claude runtime is meant (signing in to Claude, Claude Code sessions, plan usage).
 */

/** Your agent (from your room card; Claude until you pick another). */
export function useMyAgent(): AgentRef {
  return useApp((s) => defaultAgentOf(s.self), (a, b) => a.runtime === b.runtime && a.label === b.label && a.model === b.model);
}

/** Your agent's name: "Claude", "Codex". */
export function useMyAgentName(): string {
  return agentName(useMyAgent());
}

/** The agent a conversation runs on: a worktree's own pick, else its project's; a Sentinel chat's pick; else yours. */
export function useAgentIn(channel: string): AgentRef {
  return useApp(
    (s) => {
      const ws = channel.startsWith('ws:') ? s.projects.flatMap((p) => p.workspaces).find((w) => w.id === channel.slice(3)) : undefined;
      return ws ? workspaceHarness(s, ws) : (s.sentinel.chats?.chats.find((c) => c.channel === channel)?.agent ?? defaultAgentOf(s.self));
    },
    (a, b) => a.runtime === b.runtime && a.label === b.label && a.model === b.model,
  );
}

/** The name of the agent a conversation runs on. */
export function useAgentNameIn(channel: string): string {
  return agentName(useAgentIn(channel));
}

export { agentBadge, agentLabel, agentName };
