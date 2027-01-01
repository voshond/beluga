import { mainWritesLines } from './main-writes.js';
import os from 'node:os';
import type { AgentRef } from '../protocol.js';
import type { InstructionPieceView } from '../shared/agent-setup.js';
import { FILED_MEMORY_MAX, type MemoryView, PROJECT_MEMORY_MAX, USER_MEMORY_MAX } from '../shared/memory.js';
import { buildForkedAppend } from './fork-prompt.js';
import { buildGraphAppend } from './graph-prompt.js';
import { buildHonchoAppend } from './honcho-prompt.js';
import { buildMemoryAppend } from './memory-prompt.js';
import { type ShellSetup, buildAskOnlyAppend, buildChatRecallAppend, buildChatSendAppend, buildChatVarsAppend, buildCommitAppend, buildKeepAppend, buildLeanSystemAppend, buildMachineAppend, buildServedAppend, buildScratchAppend, buildSetupAppend, buildShellAppend, buildShippedAppend, buildSystemAppend, buildThreadsAppend, loginShellSetup } from './prompt.js';
import { buildSkillProposeAppend } from './skill-tools.js';
import { buildLeanAppend, buildTurnAppend } from './lean-prompt.js';
import { PLUGINS_APPEND } from './plugin-tools.js';
import { buildSharesAppend } from './share-tools.js';
import { buildSyncMainAppend } from './sync-main.js';
import { buildPrSettingsAppend } from '../workspaces/pr-settings.js';
import { reviewGuideAppend } from '../workspaces/review-guide.js';
import { buildTerminalAppend } from './terminal-prompt.js';
import type { AgentRunInput } from './types.js';
import { prTitleRuleText } from '../shared/naming.js';
import { WRITING_STYLE_DEFAULT, buildWritingStyleAppend } from '../shared/writing-style.js';
import { buildChatLinkAppend, buildViewAppend } from './view-prompt.js';
import { customPrompt } from '../workspaces/prompts.js';
import { isSentinelChat } from '../core/sentinel/model.js';

const ownInstructions = (): string | undefined => customPrompt('own-instructions');

type PieceContext = {
  readonly input: AgentRunInput;
  readonly ownerName: string;
  readonly agent?: AgentRef;
  readonly askOnly: boolean;
  readonly worktree: boolean;
  readonly shell: ShellSetup;
};

type InstructionPiece = {
  readonly id: string;
  readonly label: string;
  readonly when: string;
  readonly source: string;
  readonly text: (ctx: PieceContext) => string;
  readonly sample?: (ownerName: string) => string;
};

const SAMPLE_PROJECT = 'your-project';

const SAMPLE_USER_MEMORY: MemoryView = { scope: { kind: 'user' }, label: 'About you', entries: [{ id: 'a1b2c3', text: 'Prefers short answers and plain words.', at: 0, by: 'agent' }], used: 38, cap: USER_MEMORY_MAX, filedUsed: 0, filedCap: FILED_MEMORY_MAX };

const SAMPLE_PROJECT_MEMORY: MemoryView = { scope: { kind: 'project', root: SAMPLE_PROJECT }, label: SAMPLE_PROJECT, entries: [], used: 0, cap: PROJECT_MEMORY_MAX, filedUsed: 0, filedCap: FILED_MEMORY_MAX };

export const INSTRUCTION_PIECES: readonly InstructionPiece[] = [
  { id: 'room', label: 'Who you are in the room', when: 'Every run', source: 'src/agent/prompt.ts', text: (c) => (c.input.lean ? buildLeanSystemAppend(c.ownerName, c.agent, Boolean(c.input.board)) : buildSystemAppend(c.ownerName, c.agent)), sample: (owner) => buildSystemAppend(owner) },
  { id: 'machine', label: 'About this machine', when: 'Your own runs, when About this machine is on', source: 'Settings › Skills', text: (c) => c.input.machineBrief ?? '' },
  { id: 'memory', label: 'Beluga’s memory', when: 'Your own runs, on every runtime (never a friend’s)', source: 'Settings › Skills & instructions › Memory', text: (c) => c.input.memoryBrief ?? '', sample: () => buildMemoryAppend(SAMPLE_USER_MEMORY, SAMPLE_PROJECT_MEMORY) },
  { id: 'honcho', label: 'Honcho’s picture of you', when: 'Your own runs, with Honcho on (never a friend’s)', source: 'Settings › Advanced › Honcho', text: (c) => c.input.honchoBrief ?? '', sample: () => buildHonchoAppend('Works in TypeScript and React; prefers short commit messages.') },
  { id: 'graphs', label: 'Graphs', when: 'Every run', source: 'src/agent/graph-prompt.ts', text: (c) => (c.input.lean ? '' : buildGraphAppend(Boolean(c.input.terminal))), sample: () => buildGraphAppend() },
  { id: 'views', label: 'Views', when: 'Every run', source: 'src/agent/view-prompt.ts', text: (c) => (c.input.lean ? '' : buildViewAppend(Boolean(c.input.terminal))), sample: () => buildViewAppend() },
  { id: 'writing', label: 'Writing style', when: 'Every run, unless Writing style is Off', source: 'src/shared/writing-style.ts', text: (c) => c.input.writingBrief ?? '', sample: () => buildWritingStyleAppend(WRITING_STYLE_DEFAULT) },
  { id: 'chat-link', label: 'This chat’s address', when: 'Runs in a chat, with chat links on', source: 'src/agent/view-prompt.ts', text: (c) => (c.input.chatLink ? buildChatLinkAppend(c.input.chatLink) : '') },
  { id: 'chat-send', label: 'Messages to other chats', when: 'Your own runs, with chat links on', source: 'src/agent/prompt.ts', text: (c) => (c.input.chatTools && !c.input.askChats && !c.input.chatTools.readsOnly ? buildChatSendAppend({ selfControl: Boolean(c.input.chatTools.merge), rename: Boolean(c.input.chatTools.rename) }) : ''), sample: () => buildChatSendAppend() },
  { id: 'chat-recall', label: 'Past conversations', when: 'Your own runs, with chat links on', source: 'src/agent/prompt.ts', text: (c) => (c.input.chatTools ? buildChatRecallAppend() : ''), sample: () => buildChatRecallAppend() },
  { id: 'task', label: 'Task brief', when: 'Runs with the task board (a worktree doing a task, a main folder)', source: 'src/core/board/prompt.ts', text: (c) => c.input.taskBrief ?? '' },
  { id: 'routing', label: 'Routed task run', when: 'A worktree doing a task, with Routed task runs on (Settings › Experimental)', source: 'src/core/board/routing.ts', text: (c) => c.input.routing?.brief ?? '' },
  { id: 'plan', label: 'Plan brief', when: 'A plan’s conversations', source: 'src/core/plans/prompt.ts', text: (c) => c.input.planBrief ?? '' },
  { id: 'mac', label: 'Your Mac', when: 'Your Mac’s assistant', source: 'src/core/assistant', text: (c) => c.input.macBrief ?? '' },
  { id: 'threads', label: 'Threads of this chat', when: 'Your own runs, with threads on (not a plan’s)', source: 'src/agent/prompt.ts', text: (c) => (c.input.threadTools && !c.input.planBrief ? buildThreadsAppend({ worktree: c.worktree && !c.askOnly, readOnly: Boolean(c.input.place?.askOnly?.stays), moves: Boolean(c.input.continueInWorktree), ...sentinelPlace(c.input) }) : ''), sample: () => buildThreadsAppend({ worktree: true, readOnly: false }) },
  { id: 'orchestrate', label: 'Chat that runs work', when: 'A chat that starts worktrees and gets their reports back', source: 'src/core/agent-host.ts', text: (c) => c.input.orchestrateBrief ?? '' },
  { id: 'shared', label: 'A friend’s worktree', when: 'Your agent in a worktree a friend shared with you', source: 'src/core/shared-guest.ts', text: (c) => c.input.sharedBrief ?? '' },
  { id: 'phone', label: 'Your phone', when: 'Your own runs, with a phone set up', source: 'src/core/phone', text: (c) => c.input.phoneBrief ?? '' },
  { id: 'tools-here', label: 'Tools of this computer', when: 'Runs on a factory or with MCP servers Beluga signed in to', source: 'src/agent/types.ts', text: (c) => (c.input.lean ? '' : (c.input.toolsHere?.brief ?? '')) },
  { id: 'preview', label: 'Live previews', when: 'Your own runs, with Live previews on (Settings › Experimental)', source: 'src/core/previews', text: (c) => (c.input.terminal ? '' : (c.input.previewBrief ?? '')) },
  { id: 'initiative', label: 'Initiative', when: 'An initiative’s chats', source: 'src/core/initiatives/prompt.ts', text: (c) => c.input.initiativeBrief ?? '' },
  { id: 'sentinel', label: 'Sentinel', when: 'Your own runs (a sentinel run gets its brief)', source: 'src/core/sentinel/prompt.ts', text: (c) => c.input.sentinelBrief ?? '' },
  { id: 'shares', label: 'Shared folders', when: 'Your own runs, with shared folders set up', source: 'src/agent/share-tools.ts', text: (c) => (c.input.shareTools ? buildSharesAppend() : ''), sample: () => buildSharesAppend() },
  { id: 'plugins', label: 'Plugins', when: 'Runs that can make and change plugins', source: 'src/agent/plugin-tools.ts', text: (c) => (c.input.pluginTools ? PLUGINS_APPEND : ''), sample: () => PLUGINS_APPEND },
  { id: 'skills', label: 'Skills you propose', when: 'Your own runs', source: 'src/agent/skill-tools.ts', text: (c) => (c.input.skillTools ? buildSkillProposeAppend() : ''), sample: () => buildSkillProposeAppend() },
  { id: 'dialogue', label: 'Dialogue turn', when: 'A turn of a chaired dialogue', source: 'src/core/dialogues/prompt.ts', text: (c) => c.input.dialogue?.brief ?? '' },
  {
    id: 'setup',
    label: 'Project setup',
    when: 'Your own runs in a worktree',
    source: 'src/agent/prompt.ts',
    text: (c) => (c.input.setup && !c.askOnly ? c.input.setup.brief : ''),
    sample: () => buildSetupAppend(SAMPLE_PROJECT, 'npm ci', 'detected'),
  },
  {
    id: 'initiative-report',
    label: 'Initiative artifacts',
    when: 'Your own runs in a worktree, when there are initiatives',
    source: 'src/core/initiatives/report.ts',
    text: (c) => (c.input.initiativeReport && !c.askOnly ? c.input.initiativeReport.brief : ''),
  },
  {
    id: 'review-guide',
    label: 'Review guide',
    when: 'Your own runs in a project with a review guide',
    source: 'Project Settings › Review Guide',
    text: (c) => c.input.reviewGuideBrief ?? '',
    sample: () => reviewGuideAppend('~/.beluga/review-guides/your-project/guide.md'),
  },
  {
    id: 'pr-settings',
    label: 'Pull request settings',
    when: 'Your own runs in a project with its own merge method or PR template',
    source: 'Project Settings › Pull Requests',
    text: (c) => c.input.prSettingsBrief ?? '',
    sample: () => buildPrSettingsAppend({ mergeMethod: 'merge', prTemplate: '## What\n\n## Why' }),
  },
  { id: 'scratch', label: 'Scratch folder', when: 'Worktree runs, with Scratch folder on', source: 'src/agent/prompt.ts', text: (c) => (c.input.scratchDir ? buildScratchAppend(c.input.scratchDir) : ''), sample: () => buildScratchAppend('.beluga/scratch') },
  {
    id: 'chat-vars',
    label: 'Variables kept for this chat',
    when: 'Chats where you pasted a key (kept out of the chat)',
    source: 'src/agent/prompt.ts',
    text: (c) => (c.input.chatVars?.length ? buildChatVarsAppend(c.input.chatVars) : ''),
    sample: () => buildChatVarsAppend(['OPENAI_API_KEY']),
  },
  { id: 'shell', label: 'Your shell is zsh', when: 'Every run, when its commands run in zsh', source: 'src/agent/prompt.ts', text: (c) => buildShellAppend(c.shell), sample: () => buildShellAppend('zsh-compat') },
  {
    id: 'served',
    label: 'Serving other computers',
    when: 'Your own runs, while Beluga’s web port serves your network',
    source: 'src/agent/prompt.ts',
    text: (c) => (c.input.servedTo && !c.input.env?.BELUGA_REMOTE_CLIENT ? buildServedAppend(c.input.servedTo) : ''),
    sample: () => buildServedAppend('i9arch'),
  },
  { id: 'keep', label: 'Processes that keep running', when: 'Worktree runs', source: 'src/agent/prompt.ts', text: (c) => (c.worktree ? buildKeepAppend(c.agent) : ''), sample: () => buildKeepAppend() },
  { id: 'commit', label: 'Commit before ending', when: 'Worktree runs (not a plan’s, not in a main folder)', source: 'src/agent/prompt.ts', text: (c) => (c.worktree && !c.input.planBrief && !c.askOnly ? buildCommitAppend(c.input.place?.openPr, c.input.place?.landsOn, c.input.place?.shipped ? undefined : (c.input.place?.mergedPr ?? c.input.place?.mergedHere), c.input.place?.plastic, c.input.place?.plasticTask, c.input.place?.carried) : ''), sample: () => buildCommitAppend() },
  {
    id: 'pr-title',
    label: 'Pull request title rule',
    when: 'Worktree runs, with a title rule in Settings, Project Settings or beluga.json',
    source: 'src/shared/naming.ts',
    text: (c) => (c.worktree && !c.askOnly && c.input.place?.prTitleRule ? `\n${prTitleRuleText(c.input.place.prTitleRule)}` : ''),
    sample: () => `\n${prTitleRuleText('Start with the ticket key.')}`,
  },
  {
    id: 'shipped',
    label: 'Continue after merge',
    when: 'A worktree whose pull request merged, kept working in',
    source: 'src/agent/prompt.ts',
    text: (c) => (c.input.place?.shipped && !c.askOnly ? buildShippedAppend(c.input.place.shipped) : ''),
    sample: () => buildShippedAppend({ number: 42, into: 'main' }),
  },
  {
    id: 'forked',
    label: 'Forked from a friend’s worktree',
    when: 'A worktree forked from a friend’s',
    source: 'src/agent/fork-prompt.ts',
    text: (c) => (c.input.place?.forked && !c.askOnly ? buildForkedAppend(c.input.place.forked) : ''),
  },
  {
    id: 'lean',
    label: 'Code-only worktree',
    when: 'A worktree made without the project’s heavy asset folders',
    source: 'src/agent/lean-prompt.ts',
    text: (c) => (c.input.place?.lean && !c.input.place.plasticTask && !c.askOnly ? buildLeanAppend(c.input.place.lean) : ''),
  },
  {
    id: 'turn',
    label: 'Turn in the main folder',
    when: 'A task that takes its turn in the project’s main folder',
    source: 'src/agent/lean-prompt.ts',
    text: (c) => (c.input.place?.turn && !c.askOnly ? buildTurnAppend(c.input.place.turn) : ''),
  },
  {
    id: 'ask-only',
    label: 'Main folder: read-only',
    when: 'Runs in a project’s main folder',
    source: 'src/agent/prompt.ts',
    text: (c) => {
      const askOnly = c.input.place?.askOnly;
      if (!askOnly) return '';
      const syncMain = c.input.place?.syncMain;
      return syncMain ? buildSyncMainAppend(askOnly.project, syncMain.branch, syncMain.upstream, syncMain.native) : buildAskOnlyAppend(askOnly.project, Boolean(c.input.continueInWorktree), Boolean(c.input.board), Boolean(c.input.threadTools), askOnly.writes && mainWritesLines(c.input.place!.cwd, askOnly.writes));
    },
    sample: () => buildAskOnlyAppend(SAMPLE_PROJECT, true, true),
  },
  { id: 'terminal', label: 'Terminal view', when: 'The agent’s own terminal in Beluga', source: 'src/agent/terminal-prompt.ts', text: (c) => (c.input.terminal ? buildTerminalAppend() : ''), sample: () => buildTerminalAppend() },
  { id: 'remote-client', label: 'Driven from another computer', when: 'Runs your app started from another computer', source: 'src/agent/run-instructions.ts', text: (c) => (c.input.env?.BELUGA_REMOTE_CLIENT ? buildRemoteClientAppend() : ''), sample: () => buildRemoteClientAppend() },
  { id: 'own-instructions', label: 'Your own instructions', when: 'Every run, after the rest (Settings › Agent › Prompts)', source: 'Settings › Agent › Prompts', text: () => buildOwnInstructionsAppend(ownInstructions()), sample: () => buildOwnInstructionsAppend('Answer in plain words.') },
];

/** Your login shell as the system has it (Codex runs commands in that one, not $SHELL); $SHELL when it can't say. */
function loginShell(): string | undefined {
  try {
    return os.userInfo().shell ?? process.env.SHELL;
  } catch {
    return process.env.SHELL;
  }
}

/** Whether the threads this run starts are a sentinel's: from its own chat, or its run at work. */
function sentinelPlace(input: AgentRunInput): { readonly sentinel?: 'chat' | 'run' } {
  if (input.sentinelRun) return { sentinel: 'run' };
  return isSentinelChat(input.channel) ? { sentinel: 'chat' } : {};
}

/**
 * `shell`: the shell its commands run in, by default your login shell (Codex's, OpenCode's, Copilot's);
 * Claude's runs pass Claude Code's own, and whether zsh-compat.sh is in (runtime/claude/zsh-compat.ts).
 */
export function runInstructions(input: AgentRunInput, ownerName: string, agent?: AgentRef, shell: ShellSetup = loginShellSetup(loginShell())): string {
  const askOnly = Boolean(input.place?.askOnly);
  const ctx: PieceContext = { input, ownerName, ...(agent ? { agent } : {}), askOnly, worktree: Boolean(input.env?.KLAUD_WORKTREE), shell };
  return INSTRUCTION_PIECES.map((piece) => piece.text(ctx)).join('');
}

/** Your own instructions (Settings › Agent › Prompts, BLG-1509): last, after Beluga's. Empty: nothing. */
export function buildOwnInstructionsAppend(text: string | undefined): string {
  return text?.trim() ? `\n\nYour owner's own instructions for every run (they wrote these in Settings › Agent › Prompts):\n${text.trim()}` : '';
}

/**
 * A run your app started from another computer (BLG-803): the person isn't at this one. Their app
 * forwards this computer's servers to theirs at the same port, so localhost is the address to give.
 */
export function buildRemoteClientAppend(): string {
  return (
    '\n\nThe person you work for is on another computer (their laptop or phone), driving this one through Beluga; ' +
    "they can't see this computer's screen. Servers you start in your working folder are forwarded to them at the same port while they have this computer open in Beluga, so give " +
    'addresses as http://localhost:<port> (never this computer’s host name or IP). Do not open browsers, apps or windows ' +
    'on this computer (no `open`, `xdg-open` or browser launches): they would show here, where nobody is. A screenshot of ' +
    'this screen shows this computer, not theirs.'
  );
}

export const instructionPieces = (ownerName: string, machineNote?: string): InstructionPieceView[] =>
  INSTRUCTION_PIECES.map(({ id, label, when, source, sample }) => {
    const text = id === 'machine' ? (machineNote ? buildMachineAppend(machineNote) : undefined) : sample?.(ownerName);
    return { id, label, when, source, ...(text ? { text: text.trim() } : {}) };
  });
