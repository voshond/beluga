import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatedAgentUiFile } from '../scripts/agent-ui-prompt.js';
import { buildLibrary, OVERRIDDEN, TAUGHT, taughtLibrary } from '../packages/mac/src/components/openui/library.js';
import { buildAgentUiAppend } from '../src/agent/agent-ui-prompt.js';
import { runInstructions } from '../src/agent/run-instructions.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { stripCode } from '../src/companion/strip.js';
import { AGENT_UI_FENCE, OPENUI_FENCE, agentUiFormLines, agentUiLink, agentUiMessage, isAgentUiFence } from '../src/shared/agent-ui.js';
import { EXPERIMENTS, EXPERIMENT_INFO, experimentOn } from '../src/shared/experiments.js';

const ROOT = path.join(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');
const BLOCK = ['root = Stack([card])', 'card = Card([CardHeader("Deploy")])'].join('\n');

describe('agent UI fences and actions', () => {
  it('takes beluga-ui and OpenUI’s own openui-lang', () => {
    expect([AGENT_UI_FENCE, OPENUI_FENCE].map(isAgentUiFence)).toEqual([true, true]);
    expect(isAgentUiFence('beluga-view')).toBe(false);
    expect(isAgentUiFence(undefined)).toBe(false);
  });

  it('never sends a /command', () => {
    expect(agentUiMessage('  /merge now ')).toBe('merge now');
    expect(agentUiMessage('Fix PR #147')).toBe('Fix PR #147');
  });

  it('opens web links only', () => {
    expect(agentUiLink('https://github.com/voshond/beluga/pull/1')).toBe('https://github.com/voshond/beluga/pull/1');
    expect(agentUiLink('file:///etc/passwd')).toBeUndefined();
    expect(agentUiLink('javascript:alert(1)')).toBeUndefined();
    expect(agentUiLink(42)).toBeUndefined();
  });

  it('puts what a form holds under its message', () => {
    const state = { deploy: { env: { value: 'staging' }, notes: { value: '' }, regions: { value: ['eu', 'us'] } }, other: { x: { value: 'no' } } };
    expect(agentUiFormLines(state, 'deploy')).toBe('env: staging\nregions: eu, us');
    expect(agentUiFormLines(state, undefined)).toBe('');
  });
});

describe('agent UI on the phone', () => {
  it('stays a code chip, never guessed at as another kind of block', () => {
    const md = ['Pick one:', '', `\`\`\`${AGENT_UI_FENCE}`, BLOCK, '```', '', `\`\`\`${OPENUI_FENCE}`, '{"a": 1}', '```'].join('\n');
    const out = stripCode(md);
    expect(out.text).toBe('Pick one:\n\n[[code:0]]\n\n[[code:1]]');
    expect(out.code).toEqual([
      { lang: AGENT_UI_FENCE, lines: 2 },
      { lang: OPENUI_FENCE, lines: 1 },
    ]);
  });
});

describe('agent UI prompt', () => {
  const base = { prompt: 'hi', env: {} } as unknown as AgentRunInput;

  it('is an experiment, off until turned on', () => {
    expect(EXPERIMENTS).toContain('openui');
    expect(EXPERIMENT_INFO.openui.title).toBe('Agent UI');
    expect(experimentOn([], 'openui')).toBe(false);
    expect(experimentOn(['openui'], 'openui')).toBe(true);
  });

  it('is told only when Agent UI is on, and never in the terminal view', () => {
    const brief = buildAgentUiAppend();
    expect(runInstructions(base, 'Kayra')).not.toContain('```beluga-ui');
    expect(runInstructions({ ...base, agentUiBrief: brief }, 'Kayra')).toContain('```beluga-ui');
    expect(runInstructions({ ...base, agentUiBrief: brief, terminal: true } as AgentRunInput, 'Kayra')).not.toContain('Agent UI (an experimental');
  });

  it('teaches inline mode with Query, Mutation, bindings and built-in functions off', () => {
    const brief = buildAgentUiAppend();
    expect(brief).toContain('## Inline Mode');
    expect(brief).toContain('NeedsYouCard');
    const library = brief.slice(0, brief.indexOf('- Actions are only @ToAssistant'));
    expect(library).not.toContain('Query(');
    expect(library).not.toMatch(/@(?!ToAssistant\b|OpenUrl\b|steps\b)[A-Z]\w*/);
  });

  it('is generated from the library and checked in up to date (npm run prompt:agent-ui)', () => {
    expect(read('src/agent/agent-ui-library.generated.ts')).toBe(generatedAgentUiFile());
  });

  it('keeps React out of the daemon', () => {
    expect(read('src/agent/agent-ui-library.generated.ts')).not.toMatch(/^import /m);
  });
});

describe('agent UI library', () => {
  const full = buildLibrary();

  it('draws all of react-ui’s parts, Beluga’s views for tables and charts, and the fixed compositions', () => {
    for (const name of [...OVERRIDDEN, 'Graph', 'MetricTiles', 'NeedsYouCard', 'SentinelRunSummary', 'DatePicker', 'Carousel']) expect(full.components[name], name).toBeDefined();
    expect(Object.keys(full.components).length).toBeGreaterThan(85);
  });

  it('teaches the chosen set of about 48', () => {
    const taught = Object.keys(taughtLibrary(full).components);
    expect(taught.length).toBeGreaterThanOrEqual(TAUGHT.size);
    expect(taught.length).toBeLessThan(55);
    for (const name of TAUGHT) expect(taught, name).toContain(name);
  });
});

describe('OpenUI never phones home', () => {
  const installs = /\bnpm (ci|install|i)\b/;

  it('denies lang-core’s install script in the Mac app’s package.json', () => {
    const pkg = JSON.parse(read('packages/mac/package.json')) as { allowScripts?: Record<string, boolean> };
    expect(pkg.allowScripts?.['@openuidev/lang-core']).toBe(false);
  });

  it('sets OPENUI_TELEMETRY_DISABLED in every workflow that installs packages', () => {
    for (const file of readdirSync(path.join(ROOT, '.github/workflows'))) {
      const text = read(`.github/workflows/${file}`);
      if (!installs.test(text)) continue;
      expect(text, file).toMatch(/^env:\n(?: {2}.+\n)*? {2}OPENUI_TELEMETRY_DISABLED: '1'$/m);
    }
  });

  it('sets it in every script that installs packages', () => {
    const scripts = (dir: string): string[] => readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? scripts(`${dir}/${e.name}`) : /\.(sh|mjs)$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    const runs = (file: string): boolean => installs.test(read(file).replace(/echo "[^"]*"/g, '').replace(/^\s*\/\/.*$/gm, ''));
    const found = scripts('scripts').filter(runs);
    expect(found.length).toBeGreaterThan(0);
    for (const file of found) expect(read(file), file).toMatch(/OPENUI_TELEMETRY_DISABLED=1/);
  });

  it('stubs OpenUI’s CDN inspector in dev and in the build', () => {
    expect(read('packages/mac/vite.config.ts')).toContain("'@openuidev/devtools': path.join(import.meta.dirname, 'src/components/openui/no-devtools.ts')");
  });
});

describe('agent UI look', () => {
  it('maps every colour react-ui uses to Beluga’s tokens, so dark mode never gets its light palette', () => {
    const css = read('packages/mac/node_modules/@openuidev/react-ui/dist/layered/styles/index.css');
    const ours = new Set([...read('packages/mac/src/components/openui/openui-theme.css').matchAll(/(--openui-[\w-]+):/g)].map((m) => m[1]));
    const start = css.indexOf(':root{');
    const defaults = new Map([...css.slice(start, css.indexOf('}', start)).matchAll(/(--openui-[\w-]+):\s*([^;]+)/g)].map((m) => [m[1], m[2]]));
    const used = new Set([...css.matchAll(/var\((--openui-[\w-]+)/g)].map((m) => m[1]));
    const colours = [...used].filter((v) => /oklch|rgb|#|hsl/.test(defaults.get(v!) ?? ''));
    expect(colours.filter((v) => !ours.has(v))).toEqual([]);
  });
});
