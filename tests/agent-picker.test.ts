import { describe, expect, it } from 'vitest';
import { type PickerState, agentPicker, pickAction, runtimeOf } from '../src/shared/agent-picker.js';
import type { AgentRef } from '../src/protocol.js';
import { runtimeChoices } from '../src/shared/agent-runtimes.js';

/** The fork's agent picker behaviour: initiative and Your Mac chats, draft agents, project agents and Auto. */

const CLAUDE_MODELS = [
  { value: '', label: 'Default', description: "Claude Code's choice" },
  { value: 'opus', label: 'Opus', description: 'most capable', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'haiku', label: 'Haiku', description: 'fastest' },
];

function state(workspaces: PickerState['projects'][number]['workspaces'] = [], codex = true, model?: string): PickerState {
  return {
    runtimes: runtimeChoices((id) => (id === 'claude' ? {} : id === 'codex' && codex ? { models: [{ value: 'gpt-5-codex', label: 'GPT-5 Codex', description: 'for code' }] } : undefined)),
    models: CLAUDE_MODELS,
    prefs: model ? { model } : {},
    projects: [{ workspaces }],
  };
}

describe('agentPicker', () => {
  it("an initiative chat shows its own model, Check-in and Follow-ups the initiative model, the rest your default's", () => {
    const chats = [
      { id: 'main', channel: 'initiative:a:main' },
      { id: 'checkin', channel: 'initiative:a:checkin' },
      { id: 'watch', channel: 'initiative:a:watch', model: 'opus' },
    ];
    const st: PickerState = { ...state([], true, 'opus'), prefs: { model: 'opus', initiativeModel: 'haiku' }, initiatives: { items: [{ chats: { chats } }] } };
    expect(agentPicker(st, 'initiative:a:main')).toMatchObject({ model: 'opus', label: 'Opus' });
    expect(agentPicker(st, 'initiative:a:checkin')).toMatchObject({ model: 'haiku', label: 'Haiku' });
    expect(agentPicker(st, 'initiative:a:watch')).toMatchObject({ model: 'opus', label: 'Opus' });
  });

  it("a Your Mac chat shows its own agent, else your default's model", () => {
    const st: PickerState = { ...state([], true, 'haiku'), assistant: { chats: [{ channel: 'mac:assistant' }, { channel: 'mac:assistant:ab12', agent: { runtime: 'codex', label: 'Codex', model: 'gpt-5-codex' } }] } };
    expect(agentPicker(st, 'mac:assistant')).toMatchObject({ conversation: 'mac:assistant', runtime: 'claude', model: 'haiku', label: 'Haiku' });
    const b = agentPicker(st, 'mac:assistant:ab12');
    expect(b).toMatchObject({ runtime: 'codex', model: 'gpt-5-codex', label: 'Codex · GPT-5 Codex' });
    expect(b.groups.find((g) => g.current)?.models.find((m) => m.on)?.value).toBe('gpt-5-codex');
    expect(pickAction(b, { runtime: 'claude', label: 'Claude', isDefault: true }, '')).toEqual({ kind: 'agent', agent: { runtime: 'claude', label: 'Claude' } });
  });

  it('a new chat can carry a draft Codex agent, and then picks its models (BLG-83)', () => {
    const withCodex = agentPicker(state(), 'draft', 'claude', { runtime: 'codex', label: 'Codex', model: 'gpt-5-codex' });
    expect(withCodex).toMatchObject({ runtime: 'codex', label: 'Codex · GPT-5 Codex' });
    expect(withCodex.groups.find((g) => g.current)?.runtime).toBe('codex');
    const codexGroup = withCodex.groups.find((g) => g.runtime === 'codex')!;
    expect(pickAction(withCodex, codexGroup, 'gpt-5-codex')).toEqual({ kind: 'model', value: 'gpt-5-codex' });
  });
});

describe("agentPicker in a worktree that follows its project's agent", () => {
  const withProject = (agent?: AgentRef): PickerState => {
    const base = state([{ id: 'a', ...(agent ? { agent } : {}) }]);
    return { ...base, prefs: { model: 'opus', projectAgents: { api: { runtime: 'codex', label: 'Codex', model: 'gpt-5-codex' } } }, projects: [{ name: 'api', workspaces: base.projects[0]!.workspaces }] };
  };

  it('shows the project’s Codex, not your default Claude', () => {
    const p = agentPicker(withProject(), 'ws:a');
    expect(p).toMatchObject({ runtime: 'codex', model: 'gpt-5-codex', label: 'Codex · GPT-5 Codex' });
    expect(runtimeOf(withProject(), 'ws:a')).toBe('codex');
    expect(runtimeOf(withProject(), 'ws:other')).toBe('claude');
  });

  it('picking Claude pins it; picking the project’s runtime back is a pick too', () => {
    const p = agentPicker(withProject(), 'ws:a');
    const claude = p.groups.find((g) => g.runtime === 'claude')!;
    expect(pickAction(p, claude, '')).toEqual({ kind: 'agent', agent: { runtime: 'claude', label: 'Claude' } });
    const pinned = agentPicker(withProject({ runtime: 'claude', label: 'Claude' }), 'ws:a');
    expect(pinned.runtime).toBe('claude');
    const codex = pinned.groups.find((g) => g.runtime === 'codex')!;
    expect(pickAction(pinned, codex, '')).toEqual({ kind: 'agent', agent: { runtime: 'codex', label: 'Codex' } });
  });
});

describe('agentPicker with Auto (BLG-82, routed task runs)', () => {
  const auto = { runtime: 'claude', chip: 'Auto · Opus', description: 'Sized medium from its task', active: true };

  it('the default row becomes Auto, checked, and the chip says what it routed to, over your Settings model', () => {
    const p = agentPicker(state([{ id: 'a' }], true, 'haiku'), 'ws:a', 'claude', undefined, undefined, auto);
    expect(p.label).toBe('Auto · Opus');
    expect(p.groups[0]?.models.map((m) => [m.label, m.on])).toEqual([
      ['Auto', true],
      ['Opus', false],
      ['Haiku', false],
    ]);
    expect(p.groups[0]?.models[0]?.description).toBe('Sized medium from its task');
  });

  it('a model picked for the conversation stays checked, and Auto is the row that goes back', () => {
    const p = agentPicker(state([{ id: 'a', model: 'haiku' }]), 'ws:a', 'claude', undefined, undefined, { ...auto, active: false });
    expect(p.label).toBe('Haiku');
    expect(p.groups[0]?.models.map((m) => [m.label, m.on])).toEqual([
      ['Auto', false],
      ['Opus', false],
      ['Haiku', true],
    ]);
    expect(pickAction(p, p.groups[0]!, '')).toEqual({ kind: 'model', value: '' });
  });

  it('on Codex it adds the Auto row when its list has no default one, and says Codex in the chip', () => {
    const p = agentPicker(state([{ id: 'a', agent: { runtime: 'codex', label: 'Codex' } }]), 'ws:a', 'claude', undefined, undefined, { ...auto, runtime: 'codex', chip: 'Auto · Frontier' });
    expect(p.label).toBe('Codex · Auto · Frontier');
    expect(p.groups.find((g) => g.runtime === 'codex')?.models.map((m) => [m.label, m.on])).toEqual([
      ['Auto', true],
      ['GPT-5 Codex', false],
    ]);
  });
});
