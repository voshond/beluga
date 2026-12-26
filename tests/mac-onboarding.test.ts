import { describe, expect, it } from 'vitest';
import { LAST_SETTING, PREFS_KEY, TOUR, resumeAt, saveMark, savePlace, shouldShow, stepBy } from '../packages/mac/src/onboarding/onboarding-model.js';
import { TOUR_SENTINELS } from '../packages/mac/src/onboarding/sentinel-tour.js';
import { triggerAvailable } from '../src/core/sentinel/model.js';
import { TOUR_COPY } from '../packages/mac/src/onboarding/tour-copy.js';

/** The Mac app's first-run welcome (packages/mac/src/onboarding): when it shows, and how it steps. */

const memory = (seed: Record<string, string> = {}) => {
  const data = new Map(Object.entries(seed));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
};

describe('when the welcome shows', () => {
  it('shows on a fresh install', () => {
    expect(shouldShow(memory())).toBe(true);
  });

  it('never shows to someone who used Beluga before it existed', () => {
    expect(shouldShow(memory({ [PREFS_KEY]: '{}' }))).toBe(false);
  });
});

describe('coming back after macOS asks to quit and reopen', () => {
  const MIN = 60 * 1000;

  it('opens the first run where it was left, not at the welcome', () => {
    const store = memory();
    saveMark(store, '0.18.0', 'started');
    savePlace(store, 'screen', 0);
    expect(shouldShow(store, '', 2 * 24 * 60 * MIN)).toBe(true);
    expect(resumeAt(store, 2 * 24 * 60 * MIN)).toBe('screen');
  });
});

describe('the last steps', () => {
  it('ends on the phone (its button says Finish), then the last step', () => {
    expect(LAST_SETTING).toBe('phone');
    expect(stepBy('popups', 1)).toBe('phone');
    expect(stepBy('phone', 1)).toBe('ready');
  });
});

describe('Sentinel in the tour (BLG-1807)', () => {
  it('is one step, after a friend’s agent and a shared session (BLG-989)', () => {
    expect(stepBy('friends', 1)).toBe('together');
    expect(stepBy('together', 1)).toBe('sentinel');
    expect(stepBy('sentinel', 1)).toBe('archive');
    expect(TOUR.filter((st) => st.startsWith('sentinel') || (st as string) === 'uses')).toEqual(['sentinel']);
    expect(TOUR_COPY.sentinel?.title).toBeTruthy();
  });

  it('shows only what a sentinel can wait for, each a character of its own with an answer to tap', () => {
    for (const of of [(x: (typeof TOUR_SENTINELS)[number]) => x.id, (x: (typeof TOUR_SENTINELS)[number]) => x.bot.name, (x: (typeof TOUR_SENTINELS)[number]) => x.bot.species]) expect(new Set(TOUR_SENTINELS.map(of)).size).toBe(TOUR_SENTINELS.length);
    expect(TOUR_SENTINELS.every((x) => triggerAvailable(x.trigger) && x.answers.length >= 2)).toBe(true);
  });
});
