import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { HTTPS_BROKEN } from '../shared/git-trouble.js';
import { gitEnv, tryGit } from './git.js';
import { rememberSshRoute, sshArgsFor } from './ssh-routes.js';
import { classifyFetchError } from './sync.js';

const progress = new Map<string, string>();

export const cloneProgress = (target: string): string | undefined => progress.get(path.resolve(target));

/** One `git clone`, its last line of output kept as the progress. */
const runClone = (url: string, dir: string, extra: readonly string[] = []): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn('git', [...extra, 'clone', '--progress', '--', url, dir], { windowsHide: true, env: { ...process.env, ...gitEnv(dir), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' } });
    let output = '';
    child.stderr.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-8192);
      const lines = output.split(/[\r\n]/).map((line) => line.trim()).filter(Boolean);
      const last = lines.at(-1);
      if (last) progress.set(dir, last);
    });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(`Clone failed. Check the repository URL and your GitHub access. ${output.trim()}`)));
  });

/** When https can't get in (no sign-in, or git's https helper is broken), once more over SSH; origin stays the address given. */
const cloneOverEither = async (url: string, dir: string): Promise<void> => {
  try {
    await runClone(url, dir);
  } catch (e) {
    const failure = e instanceof Error ? e : new Error(String(e));
    const { reason } = classifyFetchError(failure.message);
    const ssh = sshArgsFor(url);
    const broken = HTTPS_BROKEN.test(failure.message);
    const said = broken ? new Error(`git can’t use https on this computer (its https helper fails). Use the repository’s SSH address. ${failure.message}`) : failure;
    if (!ssh || (reason !== 'auth' && reason !== 'https_broken')) throw said;
    await runClone(url, dir, ssh).catch(() => {
      throw said;
    });
    rememberSshRoute(url, reason === 'https_broken');
  }
};

export const cloneProject = async (remote: string, target: string): Promise<string> => {
  const url = remote.trim();
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?\/?$/i.test(url)) throw new Error('Enter a GitHub HTTPS or SSH repository URL.');
  if (!target.trim()) throw new Error('Choose a target folder.');
  const dir = path.resolve(target);
  if (progress.has(dir)) throw new Error('A clone is already running for this folder.');
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length > 0)) throw new Error('The target folder is not empty. Choose an empty folder.');
  mkdirSync(path.dirname(dir), { recursive: true });
  progress.set(dir, 'Starting clone…');
  try {
    await cloneOverEither(url, dir);
    if (!(await tryGit(dir, ['rev-parse', '--verify', 'HEAD']))) throw new Error('The repository has no commits. Add a commit before using it for worktrees.');
    return dir;
  } finally {
    progress.delete(dir);
  }
};
