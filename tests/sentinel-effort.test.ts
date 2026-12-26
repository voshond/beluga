import { describe, expect, it } from 'vitest';
import { stepEffort } from '../src/core/sentinel/model.js';
import type { AgentRef } from '../src/protocol.js';
import { fakePlaces, setup, until } from './sentinel-fakes.js';

/** BLG-498: an Ask Your Agent step's effort reaches its run, when its model takes it. */

describe('stepEffort', () => {
  it('a known effort its model takes; none, an unknown word or one the model doesn’t take: Settings’', () => {
    expect(stepEffort({ effort: 'high' }, undefined)).toBe('high');
    expect(stepEffort({ effort: 'high' }, ['low', 'medium', 'high'])).toBe('high');
    expect(stepEffort({ effort: 'max' }, ['low', 'medium', 'high'])).toBeUndefined();
    expect(stepEffort({ effort: 'turbo' }, undefined)).toBeUndefined();
    expect(stepEffort({}, ['high'])).toBeUndefined();
  });
});

describe('a step’s effort in its run', () => {
  it('goes with the step’s agent to the run’s chat, only when its model takes it', async () => {
    const set: Array<[string, AgentRef | undefined, string | null | undefined]> = [];
    const p = fakePlaces();
    const s = setup({ reply: () => 'ok', places: { ...p.places, setAgent: (id, agent, effort) => void set.push([id, agent, effort]) } });
    s.store.dispatch({ type: 'models', models: [{ value: 'opus', label: 'Opus', description: '', efforts: ['low', 'medium', 'high', 'max'] }, { value: 'haiku', label: 'Haiku', description: '', efforts: ['low'] }] });
    const made = s.sentinels.create({
      name: 'Efforts',
      projectId: 'api',
      steps: [
        { kind: 'claude', name: 'Hard', where: 'project', prompt: 'Think', runtime: 'claude', model: 'opus', effort: 'max' },
        { kind: 'claude', name: 'Quick', where: 'project', prompt: 'Skim', runtime: 'claude', model: 'haiku', effort: 'high' },
        { kind: 'claude', name: 'Default', where: 'project', prompt: 'Sum up', effort: 'medium' },
      ],
    });
    const run = s.sentinels.start(made.id, 'you');
    await until(() => !['queued', 'running'].includes(s.sentinels.runGet(run.id).run.state));
    expect(set).toEqual([
      ['c1', { runtime: 'claude', label: 'Claude', model: 'opus' }, 'max'],
      // Haiku doesn't take high: Settings' effort.
      ['c1', { runtime: 'claude', label: 'Claude', model: 'haiku' }, undefined],
      // No agent of its own: Claude on Settings' sentinel model; its levels aren't known, so the step's effort goes as it is.
      ['c1', { runtime: 'claude', label: 'Claude', model: 'sonnet' }, 'medium'],
    ]);
    expect(s.sentinels.runGet(run.id).run.steps.map((st) => st.model)).toEqual(['opus', 'haiku', 'sonnet']);
  });

  it('a step with no agent follows your default when the sentinel model is empty or your agent isn’t Claude', async () => {
    const set: Array<AgentRef | undefined> = [];
    const p = fakePlaces();
    const s = setup({ reply: () => 'ok', places: { ...p.places, setAgent: (_id, agent) => void set.push(agent) } });
    const made = s.sentinels.create({ name: 'Default', projectId: 'api', steps: [{ kind: 'claude', where: 'project', prompt: 'Sum up' }] });
    s.store.dispatch({ type: 'prefs', prefs: { sentinelModel: '' } });
    const first = s.sentinels.start(made.id, 'you');
    await until(() => !['queued', 'running'].includes(s.sentinels.runGet(first.id).run.state));
    s.store.dispatch({ type: 'prefs', prefs: { sentinelModel: 'haiku', defaultAgent: { runtime: 'codex', label: 'Codex' } } });
    const second = s.sentinels.start(made.id, 'you');
    await until(() => !['queued', 'running'].includes(s.sentinels.runGet(second.id).run.state));
    expect(set).toEqual([undefined, undefined]);
    expect(s.sentinels.runGet(second.id).run.steps[0]?.model).toBeUndefined();
  });
});
