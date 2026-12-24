import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHomeDir } from '../../../core/shares.js';
import type { AgentRunInput, OwnFolder } from '../../types.js';
import type { AskForApproval, SandboxMode } from './protocol.js';

/**
 * How a Codex run is confined (BLG-454). Codex runs its own commands and edits without asking
 * Beluga first (canGateEveryTool false), so what policy.ts would refuse per call, Codex's sandbox
 * makes unreachable instead: a permissions profile (Codex's `[permissions.<id>]`, macOS seatbelt)
 * that writes only to the run's folders, denies `.env` files, keys and credential stores outright,
 * and, for a friend's task, keeps the network off and the rest of your home out of reach.
 *
 * Who asks and how far their trust reaches (AgentRunInput.scope: full trust is 'full') pick the
 * row of CODEX_TRUST_TABLE; docs/security.md shows the same table (tests/codex-sandbox.test.ts
 * checks they match). Your own run may ask to go past the sandbox: Codex's approval request comes
 * to you through canUseTool, the same prompt as Claude's. A friend's task never can.
 */

/** Whose run it is: yours (an external agent's at full too: it is you, from another UI), an external agent's below full, a friend's (their agent asked, or a task from them), or a guest's. */
export type RunOrigin = 'own' | 'agent' | 'friend' | 'guest';

export function originOf(input: Pick<AgentRunInput, 'guest' | 'vetTool' | 'viaAgent' | 'asOwner'> & Partial<Pick<AgentRunInput, 'scope'>>): RunOrigin {
  // Read when the run starts: Codex does not stop at Beluga's gate, so a level changed later counts at the next run.
  if (input.asOwner) return input.scope === 'full' ? 'own' : 'agent';
  return input.guest ? 'guest' : input.vetTool || input.viaAgent ? 'friend' : 'own';
}

/** One row of the mapping: who asks × how far their trust reaches → sandbox and approvals. */
export interface TrustRow {
  readonly origin: RunOrigin;
  /** The trust levels it covers, in the app's words. */
  readonly trust: string;
  readonly scope: 'folder' | 'full' | 'any';
  /** Codex's built-in profile it extends. */
  readonly sandbox: ':workspace' | ':read-only' | 'refused';
  /** Reading your home outside the run's folders (credential stores are always denied). */
  readonly home: 'read' | 'denied';
  readonly network: boolean;
  /** When Codex wants past its sandbox: you're asked (on-request), or it can't (never). */
  readonly approval: AskForApproval;
  /** Your own MCP servers, plugins, apps and hooks from ~/.codex. */
  readonly yourTools: boolean;
}

export const CODEX_TRUST_TABLE: readonly TrustRow[] = [
  { origin: 'own', trust: '—', scope: 'any', sandbox: ':workspace', home: 'read', network: true, approval: 'on-request', yourTools: true },
  // Its commands run with no gate of Beluga's: a level below full has to hold in the sandbox. Network stays on for normal work, with home out of reach.
  { origin: 'agent', trust: 'An external agent below Full trust (Ask me each time needs Claude)', scope: 'any', sandbox: ':workspace', home: 'denied', network: true, approval: 'on-request', yourTools: false },
  { origin: 'friend', trust: 'Ask me each time, Trusted', scope: 'folder', sandbox: ':workspace', home: 'denied', network: false, approval: 'never', yourTools: false },
  { origin: 'friend', trust: 'Full trust', scope: 'full', sandbox: ':workspace', home: 'read', network: false, approval: 'never', yourTools: false },
  { origin: 'guest', trust: 'invited into one project', scope: 'any', sandbox: 'refused', home: 'denied', network: false, approval: 'never', yourTools: false },
];

export function trustRow(origin: RunOrigin, scope: 'folder' | 'full'): TrustRow {
  return CODEX_TRUST_TABLE.find((r) => r.origin === origin && (r.scope === 'any' || r.scope === scope))!;
}

/**
 * When this run's Codex asks you, beyond the row: while planning, never (it only looks; anything
 * past its read-only sandbox is declined anyway); your own run with "My agent asks before
 * commands" on, for every command that isn't plainly read-only ('untrusted'); the same for an
 * external agent's run its level makes ask. Friends' rows never change.
 */
export function approvalFor(row: TrustRow, opts: { readonly planning?: boolean; readonly askBeforeCommands?: boolean; readonly neverAsks?: boolean }): AskForApproval {
  if (opts.planning) return 'never';
  if (opts.neverAsks && row.origin === 'own') return 'never';
  return row.approval === 'on-request' && opts.askBeforeCommands ? 'untrusted' : row.approval;
}

/** Credential stores in your home, denied to every Codex run (shares.ts's secret paths). */
const HOME_SECRETS = [
  '.ssh',
  '.aws',
  '.azure',
  '.gcloud',
  '.kube',
  '.docker',
  '.gnupg',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  '.pgpass',
  '.config/gh',
  '.config/hub',
  '.config/gcloud',
  '.config/op',
  '.config/1password',
  '.config/doctl',
  '.claude/.credentials.json',
  '.codex/auth.json',
  '.zsh_history',
  '.bash_history',
  'Library/Keychains',
  '.klaud',
  '.klaude',
];

/** Secret files by name, denied anywhere in the run's folders. Codex's globs can only deny, so `.env` templates go too. */
const SECRET_GLOBS = ['.env*', '*.pem', '*.key', '*.p12', '*.pfx', '*.keystore', '*.jks', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', 'id_dsa*', '.npmrc', '.netrc', '.pypirc', '.git-credentials', '.pgpass', 'credentials', 'credentials.json', '.credentials.json'];

/**
 * Files in a denied store that hold no secret, read again where your home is readable (Ratel B5):
 * ssh's known host keys (git over ssh checks them) and gh's settings (its token is in hosts.yml,
 * which stays denied). Only on macOS, where a nearer rule reopening a file in a denied folder was
 * checked against the real sandbox; Linux masks denied folders and may not reopen one.
 */
const HOME_READABLE = ['.ssh/known_hosts', '.config/gh/config.yml'];

/**
 * A worktree's git dirs (Ratel B5): its own (<main>/.git/worktrees/<name>) and the repository's
 * common one (<main>/.git), where a commit's index, objects and refs go. Codex keeps them read-only
 * from inside the worktree, so a commit or `git worktree add` failed with "Operation not permitted".
 * Undefined when `root` isn't a linked worktree (a plain checkout's .git is inside it already).
 */
export function worktreeGitDirs(root: string): { readonly own: string; readonly common: string } | undefined {
  try {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(path.join(root, '.git'), 'utf8'))?.[1]?.trim();
    if (!pointer) return undefined;
    const own = path.resolve(root, pointer);
    const common = path.resolve(own, readFileSync(path.join(own, 'commondir'), 'utf8').trim());
    return { own, common };
  } catch {
    return undefined;
  }
}

/**
 * Your own run may write its worktree's git dirs, never what makes code run later: hooks and the
 * repository's config (core.hooksPath, filters, aliases), nor the worktree's own config.
 */
function gitDirRules(writable: Iterable<string>): Record<string, string> {
  const rules: Record<string, string> = {};
  for (const root of writable) {
    const dirs = worktreeGitDirs(root);
    if (!dirs) continue;
    rules[dirs.common] = 'write';
    rules[dirs.own] = 'write';
    rules[path.join(dirs.common, 'hooks')] = 'read';
    rules[path.join(dirs.common, 'config')] = 'read';
    rules[path.join(dirs.own, 'config.worktree')] = 'read';
  }
  return rules;
}

/** Codex's own features a friend's task never gets: what you set up for yourself. */
const YOUR_FEATURES = ['plugins', 'apps', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'hooks', 'memories', 'multi_agent'];

export const PROFILE = 'beluga';

export interface CodexConfinement {
  readonly row: TrustRow;
  /** Thread config: the profile, made the default, and what's switched off. */
  readonly config: Record<string, unknown>;
  readonly approval: AskForApproval;
  readonly sandbox?: SandboxMode;
}

export interface ConfinementPlace {
  readonly cwd: string;
  /** The run's other folders (shares, a fixup worktree). */
  readonly folders: readonly string[];
  /** Of those (and cwd), the ones the run may change: none in a main folder, while planning, or in a read-only share. */
  readonly writable: readonly string[];
  /** `cwd` is the folder Beluga made for this chat alone (AgentPlace.ownFolder): your own run writes in it, anyone else's only reads it. */
  readonly ownFolder?: OwnFolder;
  /** Your own MCP servers in ~/.codex/config.toml, switched off when the row says so. */
  readonly yourServers?: readonly string[];
  readonly home?: string;
  readonly belugaHome?: string;
  /** A linked worktree's git folders (workspaces/git.ts worktreeGitDirs): your own run commits, branches and merges there. */
  readonly gitDirs?: { readonly shared: string; readonly own: string };
  readonly fullAccess?: boolean;
  /** Your own run: it reads what Beluga keeps for your agents to read (a task's proof, files handed over; attachments.ts isProofFile). */
  readonly handed?: boolean;
}

/**
 * Deny a path where it really is. Linux's sandbox (bubblewrap) can't mount over a link and fails the
 * whole run ("Can't mount on symlink destination"): the ~/.klaud the home's rename leaves pointing
 * at ~/.beluga, or a dotfile manager's ~/.config/gh. A link is denied at its target (still a
 * secret); a dangling one leads nowhere and is skipped; anything else (or absent) as named.
 */
function denyAt(filesystem: Record<string, string>, p: string): void {
  let link: boolean;
  try {
    link = lstatSync(p).isSymbolicLink();
  } catch {
    link = false;
  }
  if (!link) {
    filesystem[p] = 'deny';
    return;
  }
  try {
    filesystem[realpathSync(p)] = 'deny';
  } catch {
    // Dangling: nothing to read there.
  }
}

const inside = (file: string, root: string): boolean => {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
};

/**
 * What masks `dir` but the granted folders in it: each entry beside the way down to them.
 * Links are skipped (bubblewrap can't mount over one, and the masks cover what they lead to in
 * `dir`). Undefined: `dir` can't be listed, so it stays masked whole.
 */
function masksAround(dir: string, granted: readonly string[]): string[] | undefined {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  return names.flatMap((name) => {
    const entry = path.join(dir, name);
    if (granted.includes(entry)) return [];
    if (lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink() ?? true) return [];
    return granted.some((g) => inside(g, entry)) ? (masksAround(entry, granted) ?? [entry]) : [entry];
  });
}

/**
 * Linux masks denied paths with mounts. Masking a file inside an already denied directory can
 * fail while creating its mount point. Inherit that denial instead, unless a nearer rule has
 * reopened a shared folder. Other platforms keep their existing profiles.
 *
 * A folder reopened inside a denied one (a worktree in Beluga's home) is mounted on the read-only
 * mask, and a secret file masked inside it (a .venv's cacert.pem) then failed the whole run:
 * "Can't mkdir parents for …: Read-only file system". So the denied folder is masked entry by
 * entry around it instead. Those are the entries there when the run starts.
 */
function linuxFilesystem(filesystem: Record<string, string>, minimal = false): Record<string, string> {
  if (process.platform !== 'linux') return filesystem;
  const kept = { ...filesystem };
  if (minimal) {
    kept[':minimal'] = 'read';
    const grants = Object.entries(filesystem).filter(([, access]) => access !== 'deny').map(([file]) => file);
    // Codex's :minimal system roots: a mask below one is still needed, even without an explicit grant.
    const readable = [...grants, '/bin', '/sbin', '/usr', '/etc', '/lib', '/lib64', '/nix/store', '/run/current-system/sw'];
    for (const [file, access] of Object.entries(kept)) {
      // With no broad read baseline, a denied ancestor need not mask an explicitly granted child.
      // Keep it if a broader grant exposes that ancestor: removing it would reveal private siblings.
      if (access === 'deny' && grants.some((grant) => inside(grant, file)) && !readable.some((grant) => inside(file, grant))) delete kept[file];
    }
  }
  const granted = Object.keys(kept).filter((file) => kept[file] !== 'deny' && path.isAbsolute(file));
  for (const [file, access] of Object.entries(kept)) {
    if (access !== 'deny') continue;
    const within = granted.filter((g) => g !== file && inside(g, file));
    const masks = within.length ? masksAround(file, within) : undefined;
    if (!masks) continue;
    delete kept[file];
    for (const mask of masks) kept[mask] ??= 'deny';
  }
  for (const [file, access] of Object.entries(kept)) {
    if (access !== 'deny') continue;
    let parent = path.dirname(file);
    while (parent !== file) {
      const inherited = kept[parent];
      if (inherited !== undefined) {
        if (inherited === 'deny') delete kept[file];
        break;
      }
      const next = path.dirname(parent);
      if (next === parent) break;
      parent = next;
    }
  }
  return kept;
}

/** The run's confinement as Codex thread config (see the table above). */
export function codexConfinement(origin: RunOrigin, scope: 'folder' | 'full', place: ConfinementPlace): CodexConfinement {
  const row = trustRow(origin, scope);
  const home = place.home ?? os.homedir();
  const roots = [...new Set([place.cwd, ...place.folders].map((p) => path.resolve(p)))];
  const worktrees = place.writable.map((p) => path.resolve(p));
  const ownFolder = row.origin === 'own' ? place.ownFolder : undefined;
  const writable = new Set([...worktrees, ...(ownFolder ? [path.resolve(place.cwd)] : [])]);
  if (place.fullAccess && row.origin === 'own' && writable.has(path.resolve(place.cwd))) return { row, config: {}, approval: row.approval, sandbox: 'danger-full-access' };
  const filesystem: Record<string, string> = {};
  // Your home out of reach first (a friend reaching only shared folders); git still reads its config.
  if (row.home === 'denied') {
    filesystem[home] = 'deny';
    filesystem[path.join(home, '.gitconfig')] = 'read';
  }
  for (const rel of HOME_SECRETS) denyAt(filesystem, path.join(home, rel));
  if (row.home === 'read' && process.platform === 'darwin') for (const rel of HOME_READABLE) filesystem[path.join(home, rel)] = 'read';
  // Beluga's own files (identity, settings, trust choices); the run's folders inside it stay open below.
  const beluga = place.belugaHome ?? belugaHomeDir();
  denyAt(filesystem, beluga);
  for (const name of place.handed ? ['proof', 'scratch'] : []) {
    const kept = path.join(beluga, name);
    if (!existsSync(kept)) continue;
    filesystem[kept] = 'read';
    for (const glob of [...SECRET_GLOBS, '.*_history']) filesystem[`${kept}/**/${glob}`] = 'deny';
  }
  for (const root of roots) filesystem[root] = writable.has(root) ? 'write' : 'read';
  // A project cloned into the chat's folder, or a worktree's .git there: Beluga runs git in them, so a config the run wrote would run outside the sandbox.
  for (const kept of ownFolder?.keep ?? []) filesystem[path.resolve(kept)] = 'read';
  for (const root of roots) for (const glob of SECRET_GLOBS) filesystem[`${root}/**/${glob}`] = 'deny';
  // A worktree's commits, branches and merges are written to the main checkout's .git, outside it:
  // without it every git write failed ("Git needed to write its shared metadata"). Your own run only,
  // and only where it may change the worktree. Hooks and config run code outside the sandbox the
  // next time you use git: read only.
  // Codex keeps a writable folder's .git read only, following a worktree's .git file to its own
  // folder (.git/worktrees/<name>): named here, so its index and HEAD can be written too.
  if (place.gitDirs && row.yourTools && writable.has(path.resolve(place.cwd))) {
    const g = path.resolve(place.gitDirs.shared);
    filesystem[g] = 'write';
    filesystem[path.resolve(place.gitDirs.own)] = 'write';
    filesystem[path.join(g, 'hooks')] = 'read';
    filesystem[path.join(g, 'config')] = 'read';
    filesystem[path.join(g, 'config.worktree')] = 'read';
    filesystem[path.join(path.resolve(place.gitDirs.own), 'config.worktree')] = 'read';
  }
  // Not for a chat's own folder: it is no worktree, and a .git pointer left there could name any folder (all of ~/.beluga).
  if (row.origin === 'own') Object.assign(filesystem, gitDirRules(worktrees));
  // Linux cannot reopen read-only descendants of a denied home. Start restricted runs from
  // system-tool reads instead; only the declared folders and git config expose user files.
  const minimalLinux = process.platform === 'linux' && row.home === 'denied';
  const config: Record<string, unknown> = {
    default_permissions: PROFILE,
    [`permissions.${PROFILE}`]: { ...(minimalLinux ? {} : { extends: writable.has(path.resolve(place.cwd)) ? ':workspace' : ':read-only' }), filesystem: linuxFilesystem(filesystem, minimalLinux), network: { enabled: row.network } },
  };
  if (!row.yourTools) {
    for (const name of place.yourServers ?? []) config[`mcp_servers.${name}.enabled`] = false;
    for (const feature of YOUR_FEATURES) config[`features.${feature}`] = false;
    // Your environment's tokens stay out of a friend's commands.
    config['shell_environment_policy.inherit'] = 'core';
  }
  return { row, config, approval: row.approval };
}

/**
 * A side call's confinement (codex/complete.ts): read only, as tight as a friend's task (your home
 * and its secret stores out of reach, `.env` files denied, none of your own Codex tools), whatever
 * asked for it: what a chat answer reads can come from a friend. The network is on only for a call
 * given Bash (a pull request's review runs git); one given no tools can't read the folder either.
 */
export function sideCallConfinement(cwd: string, opts: { readonly tools?: readonly string[]; readonly yourServers?: readonly string[]; readonly home?: string; readonly belugaHome?: string } = {}): CodexConfinement {
  const base = codexConfinement('friend', 'folder', { cwd, folders: [], writable: [], ...(opts.yourServers ? { yourServers: opts.yourServers } : {}), ...(opts.home ? { home: opts.home } : {}), ...(opts.belugaHome ? { belugaHome: opts.belugaHome } : {}) });
  const profile = base.config[`permissions.${PROFILE}`] as { extends?: string; filesystem: Record<string, string>; network: { enabled: boolean } };
  const tools = opts.tools ?? [];
  const filesystem = tools.length ? profile.filesystem : { ...profile.filesystem, [path.resolve(cwd)]: 'deny' };
  return { ...base, config: { ...base.config, [`permissions.${PROFILE}`]: { ...profile, ...(profile.extends ? { extends: ':read-only' } : {}), filesystem: linuxFilesystem(filesystem), network: { enabled: tools.includes('Bash') } } } };
}

/** The table as docs/security.md shows it. */
export function trustTableMarkdown(): string {
  const yes = (b: boolean): string => (b ? 'on' : 'off');
  const who: Record<RunOrigin, string> = { own: 'Your own run', agent: "An external agent's run", friend: "A friend's task", guest: 'A guest' };
  const lines = [
    '| Who asks | Trust | Files | Rest of your home | Network | `.env`, keys, credential stores | Going past the sandbox | Your Codex tools |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...CODEX_TRUST_TABLE.map((r) =>
      r.sandbox === 'refused'
        ? `| ${who[r.origin]} | ${r.trust} | refused | | | | | |`
        : `| ${who[r.origin]} | ${r.trust} | ${r.sandbox === ':workspace' ? "write the run's folders" : 'read only'} | ${r.home} | ${yes(r.network)} | denied by the sandbox | ${r.approval === 'on-request' ? 'asks you' : 'not possible'} | ${yes(r.yourTools)} |`,
    ),
  ];
  return lines.join('\n');
}
