import { describe, expect, it } from 'vitest';
import { ToolParamSchema, extractParamNames, firstValueOf, normalizeCommandSig, optionsFrom, paramProblem, shellQuote, substituteParams, toolParamsOf } from '../src/workspaces/toolbox.js';

describe('shellQuote', () => {
  it('passes safe values through', () => {
    expect(shellQuote('hello')).toBe('hello');
    expect(shellQuote('arch')).toBe('arch');
    expect(shellQuote('user@host.example.com')).toBe('user@host.example.com');
  });

  it('wraps values with spaces in single quotes', () => {
    expect(shellQuote('hello world')).toBe("'hello world'");
  });

  it('escapes single quotes inside values', () => {
    expect(shellQuote("it's alive")).toBe("'it'\\''s alive'");
  });

  it('wraps empty string as empty single-quoted string', () => {
    expect(shellQuote('')).toBe("''");
  });

  it('wraps paths with slashes', () => {
    expect(shellQuote('/usr/local/bin')).toBe('/usr/local/bin');
  });

  it('wraps values with shell metacharacters', () => {
    expect(shellQuote('$(whoami)')).toBe("'$(whoami)'");
    expect(shellQuote('a;b')).toBe("'a;b'");
    expect(shellQuote('a|b')).toBe("'a|b'");
  });
});

describe('substituteParams', () => {
  it('replaces a single placeholder', () => {
    expect(substituteParams('ssh {{host}}', { host: 'arch' })).toBe('ssh arch');
  });

  it('shell-quotes values with spaces', () => {
    expect(substituteParams('echo {{msg}}', { msg: 'hello world' })).toBe("echo 'hello world'");
  });

  it('shell-quotes values with special characters', () => {
    expect(substituteParams('echo {{v}}', { v: "it's a test" })).toBe("echo 'it'\\''s a test'");
  });

  it('leaves unknown placeholders untouched', () => {
    expect(substituteParams('ssh {{host}} -p {{port}}', { host: 'arch' })).toBe("ssh arch -p {{port}}");
  });

  it('replaces multiple distinct placeholders', () => {
    expect(substituteParams('rsync -a {{src}} {{dst}}', { src: '/home/user/data', dst: 'nas:/volume1/backup' })).toBe('rsync -a /home/user/data nas:/volume1/backup');
  });

  it('replaces the same placeholder multiple times', () => {
    expect(substituteParams('cp {{f}} {{f}}.bak', { f: 'my file.txt' })).toBe("cp 'my file.txt' 'my file.txt'.bak");
  });
});

describe('extractParamNames', () => {
  it('returns empty array for no placeholders', () => {
    expect(extractParamNames('echo hello')).toEqual([]);
  });

  it('returns param names in order of first appearance', () => {
    expect(extractParamNames('ssh {{host}} -l {{user}}')).toEqual(['host', 'user']);
  });

  it('deduplicates repeated placeholders', () => {
    expect(extractParamNames('cp {{f}} {{f}}.bak')).toEqual(['f']);
  });

  it('trims whitespace inside double braces', () => {
    expect(extractParamNames('echo {{ name }}')).toEqual(['name']);
  });
});

describe('normalizeCommandSig', () => {
  it('replaces known home paths with ~', () => {
    expect(normalizeCommandSig('cat /home/voshond/.bashrc')).toBe('cat ~/.bashrc');
    expect(normalizeCommandSig('ls /Users/martin/Documents')).toBe('ls ~/Documents');
  });

  it('replaces known hostnames with <host>', () => {
    expect(normalizeCommandSig('ssh arch')).toBe('ssh <host>');
    expect(normalizeCommandSig('rsync -a . m1arch:/data')).toBe('rsync -a . <host>:/data');
  });

  it('trims whitespace', () => {
    expect(normalizeCommandSig('  ls -la  ')).toBe('ls -la');
  });

  it('truncates long commands at 200 chars', () => {
    const long = 'echo ' + 'x'.repeat(300);
    expect(normalizeCommandSig(long).length).toBeLessThanOrEqual(200);
  });
});

describe('select params and what a run needs (BLG-153)', () => {
  const command = 'ssh -t {{host}} node dist/login.js {{provider}}';
  const params = [{ name: 'host', kind: 'host' as const }, { name: 'provider', kind: 'select' as const, options: ['claude', 'codex'] }];

  it('refuses a run with a param left out, which would reach the command as {{name}}', () => {
    expect(paramProblem(command, params, { host: 'nas' })).toBe('Give a value for {{provider}}.');
    expect(paramProblem('echo {{msg}}', undefined, {})).toBe('Give a value for {{msg}}.');
  });

  it('takes only one of a select param’s options', () => {
    expect(paramProblem(command, params, { host: 'nas', provider: 'gemini' })).toBe('{{provider}} must be one of: claude, codex.');
    expect(paramProblem(command, params, { host: 'nas', provider: 'codex' })).toBeUndefined();
  });

  it('lists every param in the command, undeclared ones as text, and picks the first option', () => {
    expect(toolParamsOf({ command: `${command} {{extra}}`, params })).toEqual([...params, { name: 'extra', kind: 'text' }]);
    expect(firstValueOf(params[1]!, [])).toBe('claude');
    expect(firstValueOf(params[0]!, ['arch', 'nas'])).toBe('arch');
  });

  it('reads options typed on one line', () => {
    expect(optionsFrom('claude, codex|claude\n gemini ')).toEqual(['claude', 'codex', 'gemini']);
  });

  it('wants options on a select param', () => {
    expect(ToolParamSchema.safeParse({ name: 'provider', kind: 'select' }).success).toBe(false);
    expect(ToolParamSchema.safeParse(params[1]).success).toBe(true);
  });
});
