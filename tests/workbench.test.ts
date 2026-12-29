
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Initiatives } from '../src/core/initiatives/initiatives.js';
import { MacAssistant } from '../src/core/assistant/assistant.js';
import { attachAssistant } from '../src/core/assistant/registry.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { ASSISTANT_TITLE, assistantChannel } from '../src/shared/assistant.js';
import { initiativeChatChannel } from '../src/core/initiatives/model.js';
import { attachInitiatives } from '../src/core/initiatives/registry.js';
import { sentinelChatChannel } from '../src/core/sentinel/model.js';
import { Store, initialState } from '../src/core/store.js';
import type { PullRequest } from '../src/core/work-store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { setupId } from '../src/core/workbench.js';
import { attach, waitFor } from './helpers.js';
import { canClone } from '../src/workspaces/clone-tree.js';

/** Windows' runners make worktrees and start Git Bash several times slower. */
const SLOW = process.platform === 'win32' ? 3 : 1;

const keys = deriveKeys(generateSecret());
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];
const home = process.env.BELUGA_HOME;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-bench-')));
  process.env.BELUGA_HOME = path.join(base, 'klaud-home');
  terminals = new TerminalManager();
});

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  process.env.BELUGA_HOME = home;
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

function repo(files: Record<string, string> = {}): string {
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(base, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(dir, 'README.md'), '# app\n');
  for (const [f, c] of Object.entries(files)) writeFileSync(path.join(dir, f), c);
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}

async function solo(dir: string, opts: { findPr?: (d: string, b: string) => Promise<PullRequest | undefined>; script?: (i: AgentRunInput) => Promise<string>; fixSetup?: AgentBackend['fixSetup']; agent?: Partial<AgentBackend> } = {}) {
  const store = new Store(initialState('test', 'ask'));
  const client = new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'kay', shares: [], agent: true }, reconnect: false });
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [dir], hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const desktop: string[] = [];
  const opened: string[] = [];
  const session = new Session({
    client,
    store,
    shares: new ShareService([]),
    agentCwd: base,
    workspaces,
    terminals,
    hasGh: async () => true,
    findPr: opts.findPr ?? (async () => undefined),
    open: (t) => void opened.push(t),
    desktopNotify: (n) => void desktop.push(n.title),
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    saveSettings: () => undefined,
    createAgent: (): AgentBackend => ({
      run: async (input) => {
        runs.push(input);
        input.onEvent('usage', JSON.stringify({ input: 1000, output: 200, cacheRead: 5000, cacheWrite: 300, cost: 0.05, session: 's1' }));
        return opts.script ? opts.script(input) : 'done';
      },
      ...(opts.fixSetup ? { fixSetup: opts.fixSetup } : {}),
      ...opts.agent,
    }),
  });
  const screen = attach(session);
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  return { session, store, state: store.getState, screen: screen.store, runs, workspaces, desktop, opened, bench: session.workbench! };
}

const projectOf = (w: WorkspaceManager) => w.list.find((p) => p.root)!;

describe('setup and run scripts', () => {

  it.skipIf(process.platform === 'win32')('reuses the main folder’s installed packages, and installs from scratch when setup fails with them (BLG-1065)', async () => {
    hub = await startHub({ keys });
    const lock = JSON.stringify({ name: 'app', lockfileVersion: 3, packages: { '': { name: 'app' }, 'node_modules/left-pad': { version: '1.3.0' } } });
    // The first setup in a worktree with the reused packages fails (as if they didn't fit); from scratch it works.
    const setup = 'if [ -f node_modules/left-pad/index.js ]; then echo "with the reused ones"; exit 4; fi; touch .ready';
    const dir = repo({ 'package-lock.json': lock, 'package.json': '{"name":"app"}', '.gitignore': 'node_modules/\n', 'klaud.json': JSON.stringify({ scripts: { setup } }) });
    // Only where the disk clones (a Mac always does; Linux on btrfs or XFS).
    const clones = (await canClone(dir, path.join(base, 'home', 'workspaces'))).ok;
    if (process.platform !== 'darwin' && !clones) return;
    expect(clones).toBe(true);
    mkdirSync(path.join(dir, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
    writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/left-pad': { version: '1.3.0' } } }));
    const kay = await solo(dir);
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'reuse');
    await waitFor(() => kay.state().approvals.length === 1, 4000);
    kay.session.answerApproval('yes');
    await waitFor(() => kay.state().setup[ws!.id]?.status === 'done', SLOW * 20_000).catch((err: unknown) => {
      throw new Error(`${String(err)}: ${JSON.stringify({ setup: kay.state().setup[ws!.id], terminal: terminals.get(setupId(ws!.id))?.backlog().slice(-400) })}`);
    });
    expect(existsSync(path.join(ws!.path, '.ready'))).toBe(true);
    // What was reused went before it ran again.
    expect(existsSync(path.join(ws!.path, 'node_modules'))).toBe(false);
    expect(terminals.get(setupId(ws!.id))!.backlog()).not.toContain('Reused node_modules');

    // When it fits, it stays, and the terminal says where it came from.
    rmSync(path.join(dir, 'klaud.json'));
    kay.bench.setScript(projectOf(kay.workspaces).id, 'setup', 'test -f node_modules/left-pad/index.js && touch .ready');
    const next = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'reuse-two');
    await waitFor(() => kay.state().setup[next!.id]?.status === 'done', SLOW * 20_000).catch((err: unknown) => {
      throw new Error(`${String(err)}: ${JSON.stringify({ setup: kay.state().setup[next!.id], terminal: terminals.get(setupId(next!.id))?.backlog().slice(-400) })}`);
    });
    expect(terminals.get(setupId(next!.id))!.backlog()).toContain('Reused node_modules from the main folder (same package-lock.json)');
    expect(existsSync(path.join(next!.path, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
  }, 90_000);

  it("your Claude in a worktree is told the setup, and can correct it for the next worktree", async () => {
    hub = await startHub({ keys });
    const dir = repo();
    const kay = await solo(dir);
    const id = projectOf(kay.workspaces).id;
    kay.bench.setScript(id, 'setup', 'true');
    const ws = await kay.session.workspaces!.newWorktree(id, 'tells');
    const tools = kay.bench.setupForRun(ws!.id)!;
    expect(tools.brief).toContain('Beluga runs its setup once: `true` (set by the owner)');
    expect(tools.set('true', 'same')).toBe('The setup is already `true`.');
    expect(tools.set('true && (cd app && npm install)', 'app had no node_modules')).toContain('Saved');
    await waitFor(() => projectOf(kay.workspaces).scripts?.setup?.source === 'claude', 4000);
    expect(projectOf(kay.workspaces).scripts?.setup?.command).toBe('true && (cd app && npm install)');
    // Its runs get them.
    kay.session.askOwnClaude('hi', `ws:${ws!.id}`);
    await waitFor(() => kay.runs.length === 1, 4000);
    expect(kay.runs[0]?.setup?.brief).toContain('`true && (cd app && npm install)` (worked out by an agent)');
  }, 60_000);

  it('your Claude in a worktree can name it after the work once it knows it; a name you gave stays', async () => {
    hub = await startHub({ keys });
    const dir = repo();
    const kay = await solo(dir);
    const id = projectOf(kay.workspaces).id;
    const ws = await kay.session.workspaces!.newWorktree(id, 'run-117', { ticket: 'RUN-117' });
    expect(ws!.branch).toBe('RUN-117/work');
    const tools = kay.bench.setupForRun(ws!.id)!;
    expect(tools.brief).toContain('This worktree is named "run-117"');
    expect(await tools.name!('run-117-fix-nav-offset')).toContain('Renamed to "run-117-fix-nav-offset", branch RUN-117/fix-nav-offset');
    const named = kay.workspaces.find(ws!.id)!;
    expect(named.name).toBe('run-117-fix-nav-offset');
    expect(named.branch).toBe('RUN-117/fix-nav-offset');
    expect(await tools.name!('run-117-fix-nav-offset')).toContain('It stays');
    expect((await kay.workspaces.renameByUser(ws!.id, 'mine')).branch).toBe('RUN-117/mine');
    expect(await tools.name!('something-else')).toContain('keeps that name');
    const later = kay.bench.setupForRun(ws!.id)!;
    expect(later.name).toBeUndefined();
    expect(later.brief).not.toContain('name_worktree');
  }, 60_000);
});

describe('pull requests', () => {
  it('asks Claude with your PR instructions, then follows the PR and its checks', async () => {
    hub = await startHub({ keys });
    const dir = repo();
    let pr: PullRequest | undefined;
    const kay = await solo(dir, { findPr: async () => pr });
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'auth');
    kay.bench.createPr(ws!.id, 'mention the migration');
    await waitFor(() => kay.runs.length === 1, 4000);
    expect(kay.runs[0]?.prompt).toContain('gh pr create --base main --head beluga/auth');
    expect(kay.runs[0]?.prompt).toContain('For this pull request, also: mention the migration');
    expect(kay.runs[0]?.prompt).toContain('## Why');

    kay.screen.dispatch({ type: 'view', view: { kind: 'overview' } });
    pr = { number: 7, url: 'https://github.com/x/app/pull/7', state: 'OPEN', title: 'Add auth', draft: false, checks: 'pending' };
    await kay.bench.refreshPrs(ws!.id);
    expect(kay.state().prs[ws!.id]?.number).toBe(7);
    await waitFor(() => kay.state().inbox.some((n) => n.title === 'Pull request #7 is open for auth'), 4000);
    pr = { ...pr, checks: 'failing' };
    await kay.bench.refreshPrs(ws!.id);
    await waitFor(() => kay.state().inbox.some((n) => n.title === 'Checks failing on PR #7'), 4000);
    kay.bench.fixChecks(ws!.id);
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(kay.runs[1]?.prompt).toContain('gh run view --log-failed');
    kay.bench.openPr(ws!.id);
    expect(kay.opened).toEqual(['https://github.com/x/app/pull/7']);
  });
});

describe('models and search', () => {
  it('uses the model picked for a conversation, else your default', async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const ws = await kay.session.workspaces!.newWorktree(projectOf(kay.workspaces).id, 'm');
    kay.bench.setModel(undefined, 'haiku');
    kay.session.askOwnClaude('hi', `ws:${ws!.id}`);
    await waitFor(() => kay.runs.length === 1, 4000);
    expect(kay.runs[0]?.model).toBe('haiku');
    kay.bench.setModel(`ws:${ws!.id}`, 'opus');
    kay.session.setPrefs({ effort: 'high' });
    kay.session.askOwnClaude('again', `ws:${ws!.id}`);
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(kay.runs[1]).toMatchObject({ model: 'opus', effort: 'high' });
    expect(kay.workspaces.find(ws!.id)?.model).toBe('opus');
    // An initiative's chat keeps its own: picking there never moves the default for every conversation.
    kay.bench.setModel('initiative:checkout:main', 'fable');
    expect(kay.state().prefs.model).toBe('haiku');
  });

  it('names a Your Mac chat in memory by its title and opens it, once per chat', async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const dir = path.join(base, 'assistant');
    const mac = new MacAssistant({ store: kay.store, dir, selfId: () => 'me', system: pretendSystem() });
    attachAssistant(kay.session, mac);
    const chat = mac.newChat({ ask: true });
    const channel = assistantChannel(chat);
    kay.store.dispatch({ type: 'chat', id: 'a', from: 'me', text: 'the loaded quince', ts: 7, byAgent: false, channel });
    writeFileSync(path.join(dir, 'chats', chat, 'history.json'), JSON.stringify([{ id: 'a', type: 'chat', channel, from: 'me', name: 'kay', text: 'the loaded quince', ts: 7, byAgent: false }]));

    kay.bench.search('quince');
    expect(kay.state().search.hits.map((h) => [h.channel, h.place])).toEqual([[channel, `${ASSISTANT_TITLE} › the loaded quince`]]);
    kay.bench.openHit(0);
    expect(kay.screen.getState().view).toEqual({ kind: 'assistant', chat });
    mac.stop();
  });

  it('finds an initiative chat’s saved words, names where they are and opens that chat on its page', async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const dir = path.join(base, 'initiatives-local');
    const initiatives = new Initiatives({ store: kay.store, root: path.join(base, 'initiatives'), dir, selfId: () => kay.state().selfId, ask: () => undefined, checkIns: () => undefined, commit: false });
    await initiatives.start();
    attachInitiatives(kay.session, initiatives);
    const { slug } = await initiatives.create({ name: 'Checkout v2' });
    const channel = initiativeChatChannel(slug, 'main');
    mkdirSync(path.join(dir, slug, 'chats', 'main'), { recursive: true });
    writeFileSync(path.join(dir, slug, 'chats', 'main', 'history.json'), JSON.stringify([{ id: 'i', type: 'chat', channel, from: 'me', name: 'kay', text: 'a persimmon question', ts: 9, byAgent: false }]));

    kay.bench.search('persimmon');
    expect(kay.state().search.hits.map((h) => [h.channel, h.place])).toEqual([[channel, 'Checkout v2 › a persimmon question']]);
    kay.bench.openHit(0);
    expect(kay.screen.getState().view).toEqual({ kind: 'initiative_page', slug, chat: 'main' });
    expect(kay.state().log.some((l) => l.channel === channel && l.id === 'i')).toBe(true);

    kay.bench.search('persimmon');
    expect(kay.state().search.hits.map((h) => h.place)).toEqual(['Checkout v2 › a persimmon question']);
    initiatives.stop();
  });

  it('routes a hit in a Sentinel chat, and leaves the view alone for a channel it cannot open', async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const say = (id: string, channel: string, text: string): void => kay.store.dispatch({ type: 'chat', id, from: 'me', text, ts: 8, byAgent: false, channel });
    say('s', sentinelChatChannel('c1'), 'a damson alert');
    kay.bench.search('damson');
    kay.bench.openHit(0);
    expect(kay.screen.getState().view).toEqual({ kind: 'sentinel_chat', chat: 'c1' });

    say('x', 'somewhere:else', 'a medlar note');
    kay.bench.search('medlar');
    kay.bench.openHit(0);
    expect(kay.screen.getState().view).toEqual({ kind: 'sentinel_chat', chat: 'c1' });
  });

  it('opens a hit in a chat with a friend or a group as that conversation, as the sidebar does', async () => {
    hub = await startHub({ keys });
    const kay = await solo(repo());
    const say = (id: string, channel: string, text: string): void => kay.store.dispatch({ type: 'chat', id, from: 'me', text, ts: 8, byAgent: false, channel });
    say('d', 'dm:peer123', 'a quince recipe');
    kay.bench.search('quince');
    kay.bench.openHit(0);
    expect(kay.screen.getState().view).toEqual({ kind: 'conversation', id: 'dm:peer123' });

    say('g', 'group:g7', 'a loquat tree');
    kay.bench.search('loquat');
    kay.bench.openHit(0);
    expect(kay.screen.getState().view).toEqual({ kind: 'conversation', id: 'group:g7' });
  });
});
