import { describe, expect, it } from 'vitest';
import type { LogItem, SubAgent } from '../src/core/store.js';
import type { StepSummary } from '../src/shared/steps.js';
import { READS_AFTER_STEP, STEERED_IN, STOPPING_FOR, TAKEN_BACK, placeSteered, steeredMessages } from '../src/shared/claude-notices.js';
import { Store, initialState } from '../src/core/store.js';
import { inHead, isLiveTurn, subInHead, withLiveTails, wordsOf } from '../packages/mac/src/chat/live-tail.js';
import { marksOf } from '../src/core/store.js';

/** A turn you spoke during goes on below what you said; once it ends it stays where it was drawn (BLG-22). */

type Agent = Extract<LogItem, { type: 'agent' }>;
const chat = (id: string, ts: number): LogItem => ({ id, type: 'chat', channel: 'ws:1', from: 'me', name: 'me', text: id, ts, byAgent: false });
const turn = (id: string, ts: number, more: Partial<Agent> = {}): Agent => ({
  id,
  type: 'agent',
  channel: 'ws:1',
  requestId: id,
  owner: 'me',
  ownerName: 'me',
  requesterName: 'me',
  status: 'tool',
  text: '',
  steps: [],
  subagents: [],
  ts,
  ...more,
});
/** The chat's order: row ids, a split turn's parts marked. */
const order = (rows: readonly LogItem[]) => withLiveTails(rows).map((x) => (x.part ? `${x.row.id}:${x.part.side}` : x.row.id));

describe('withLiveTails', () => {
  it('draws a running turn’s live part below messages sent during it, its head where it began', () => {
    expect(order([chat('ask', 1), turn('c', 2), chat('steer 1', 5), chat('steer 2', 7)])).toEqual(['ask', 'c:head', 'steer 1', 'steer 2', 'c:tail']);
  });

  it('when the turn ends, its parts don’t move: the same order running and answered', () => {
    const during = [chat('ask', 1), turn('c', 2), chat('steer', 5)];
    const after = [chat('ask', 1), turn('c', 2, { status: 'done', text: 'answer', endTs: 20 }), chat('steer', 5)];
    expect(order(after)).toEqual(order(during));
  });

  it('a queued message’s own turn comes after the finished turn’s tail', () => {
    const rows = [chat('ask', 1), turn('c', 2, { status: 'done', text: 'answer', endTs: 20 }), chat('next', 5), turn('d', 5, { status: 'tool' })];
    expect(order(rows)).toEqual(['ask', 'c:head', 'next', 'c:tail', 'd']);
  });

  it('leaves a finished turn without an end time whole (saved before it was kept)', () => {
    expect(order([turn('c', 2, { status: 'done', text: 'answer' }), chat('later', 5)])).toEqual(['c', 'later']);
  });
});

describe('one working line per Claude, always its last row (BLG-54)', () => {
  const sub = (id: string, status: SubAgent['status'], kind: SubAgent['kind'] = 'background'): SubAgent => ({ id, title: id, steps: [], status, kind });
  /** The chat's order, a split turn's parts marked, `*` on the row with the working line. */
  const drawn = (rows: readonly LogItem[]) => withLiveTails(rows).map((x) => `${x.part ? `${x.row.id}:${x.part.side}` : x.row.id}${x.working ? `*${x.working.id}` : ''}`);
  const workingLines = (rows: readonly LogItem[]) => withLiveTails(rows).filter((x) => x.working).length;

  it('what a taken-over turn left running (background jobs, sub-agents) goes to the very bottom, with the one working line', () => {
    const rows = [chat('ask', 1), turn('c', 2, { text: 'Started the jobs', subagents: [sub('npm run build', 'running'), sub('done one', 'done')] }), chat('also', 5), turn('d', 6)];
    const shown = withLiveTails(rows);
    expect(drawn(rows)).toEqual(['ask', 'c:head', 'also', 'c:tail', 'd', 'c:live*d']);
    // Its running work is drawn there, the rest where it started.
    expect(shown.find((x) => x.key === 'c:tail')?.subs).toBe('settled');
    expect(shown.find((x) => x.key === 'c:live')?.subs).toBe('running');
    // d answered: the working line says what still runs (c's background job), still last.
    const after = [...rows.slice(0, 3), turn('d', 6, { status: 'done', text: 'ok', endTs: 9 })];
    expect(drawn(after)).toEqual(['ask', 'c:head', 'also', 'c:tail', 'd', 'c:live*c']);
    expect(withLiveTails(after).at(-1)?.working?.id).toBe('c');
  });

  it('never two working lines for one Claude, however many of its cards still say they run', () => {
    const rows = [turn('a', 1, { between: 'thinking' }), chat('x', 2), turn('b', 3), chat('y', 4), turn('c', 5, { between: 'writing', text: 'So far' })];
    expect(workingLines(rows)).toBe(1);
    expect(withLiveTails(rows).at(-1)?.working?.id).toBe('c');
  });
});

describe('a steered message: sent, then read (BLG-54)', () => {
  const said = (id: string, ts: number, request: string): LogItem => ({ ...(chat(id, ts) as Extract<LogItem, { type: 'chat' }>), request });

  it('waits on the message until Claude reads it; the note card isn’t drawn', () => {
    const items = [chat('ask', 1), turn('c', 2), said('m', 5, 'r2'), turn('n', 5, { requestId: 'r2', status: 'started', text: READS_AFTER_STEP })];
    const { waiting, notes } = steeredMessages(items);
    expect(waiting.get('m')).toEqual({ request: 'r2', waiting: 'next_step' });
    expect([...notes]).toEqual(['n']);
    // Its step being stopped for it (Send now, a long step).
    expect(steeredMessages([items[2]!, turn('n', 5, { requestId: 'r2', status: 'started', text: STOPPING_FOR })]).waiting.get('m')?.waiting).toBe('stopping');
    // Read mid-turn: nothing waits; the note still isn't drawn.
    const read = steeredMessages([items[2]!, turn('n', 5, { requestId: 'r2', status: 'done', text: STEERED_IN })]);
    expect(read.waiting.size).toBe(0);
    expect([...read.notes]).toEqual(['n']);
    // Its own turn: nothing waits, and the card is a turn like any other.
    const own = steeredMessages([items[2]!, turn('n', 5, { requestId: 'r2', status: 'started', text: '' })]);
    expect(own.waiting.size).toBe(0);
    expect(own.notes.size).toBe(0);
  });

  it('taken back (Cancel): the message and its card are gone from the chat, and it isn’t a turn', () => {
    const gone = steeredMessages([chat('ask', 1), said('m', 5, 'r2'), turn('n', 5, { requestId: 'r2', status: 'error', text: TAKEN_BACK })]);
    expect(gone.waiting.size).toBe(0);
    expect([...gone.notes].sort()).toEqual(['m', 'n']);
    expect(isLiveTurn({ status: 'error', text: TAKEN_BACK })).toBe(false);
  });

  it('a message that doesn’t know its request keeps its note card', () => {
    expect(steeredMessages([chat('m', 5), turn('n', 5, { requestId: 'r2', status: 'started', text: READS_AFTER_STEP })]).notes.size).toBe(0);
  });

  it('the store: the note goes once its own turn starts, a newer note replaces it, Claude’s words follow', () => {
    const store = new Store(initialState('room', 'auto'));
    const ev = (event: 'text' | 'started', text = '') => store.dispatch({ type: 'agent_event', owner: 'me', requestId: 'r2', requester: 'me', event, text, ts: 1, channel: 'ws:1' });
    const card = () => store.getState().log.find((l) => l.type === 'agent' && l.requestId === 'r2') as Agent;
    ev('text', READS_AFTER_STEP);
    expect(card().text).toBe(READS_AFTER_STEP);
    ev('text', STOPPING_FOR);
    expect(card().text).toBe(STOPPING_FOR);
    ev('started');
    expect(card().text).toBe('');
    ev('text', 'Looking at the retries');
    expect(card().text).toBe('Looking at the retries');
  });
});

describe('placeSteered', () => {
  const said = (id: string, ts: number, request: string): LogItem => ({ ...(chat(id, ts) as Extract<LogItem, { type: 'chat' }>), request });
  /** The chat's order as ChatLog builds it: notes out, steers placed, turns split, waiting steers last. */
  const drawn = (items: readonly LogItem[]) => {
    const steered = steeredMessages(items);
    const { rows, pending } = placeSteered(items.filter((l) => !steered.notes.has(l.id)), steered);
    return [...withLiveTails(rows).map((x) => (x.part ? `${x.row.id}:${x.part.side}` : x.row.id)), ...pending.map((l) => `${l.id}:pending`)];
  };

  it('read mid-turn: drawn where Claude read it, the turn going on below', () => {
    const items = [chat('ask', 1), turn('c', 2), said('m', 5, 'r2'), turn('n', 5, { requestId: 'r2', status: 'done', text: STEERED_IN, endTs: 9 })];
    expect(drawn(items)).toEqual(['ask', 'c:head', 'm', 'c:tail']);
    const { rows } = placeSteered(items.filter((l) => l.id !== 'n'), steeredMessages(items));
    expect(rows.find((l) => l.id === 'm')?.ts).toBe(9);
    // After what was said before it was read.
    const more = [...items.slice(0, 3), chat('later', 7), items[3]!];
    expect(drawn(more)).toEqual(['ask', 'c:head', 'later', 'm', 'c:tail']);
  });
});

describe('inHead', () => {
  const step = (id: string, startedAt: number, more: Partial<StepSummary> = {}): StepSummary => ({ id, kind: 'tool', title: id, status: 'done', startedAt, ...more });

  it('keeps only steps that had finished before the cut', () => {
    expect(inHead(step('a', 1, { endedAt: 3 }), 5)).toBe(true);
    expect(inHead(step('b', 1, { durationMs: 2 }), 5)).toBe(true);
    expect(inHead(step('c', 4, { endedAt: 8 }), 5)).toBe(false);
    expect(inHead(step('d', 6, { endedAt: 7 }), 5)).toBe(false);
  });
});

describe('subInHead', () => {
  const sub = (id: string, more: Partial<SubAgent> = {}): SubAgent => ({ id, title: id, steps: [], status: 'done', kind: 'background', startedAt: 1, ...more });

  it('keeps background work that had finished before the cut (BLG-45)', () => {
    expect(subInHead(sub('a', { endedAt: 3 }), 5)).toBe(true);
    expect(subInHead(sub('b', { endedAt: 8 }), 5)).toBe(false);
  });

  it('never one still running, or one whose end it can’t place', () => {
    expect(subInHead(sub('run', { status: 'running' }), 5)).toBe(false);
    expect(subInHead(sub('old'), 5)).toBe(false);
  });
});

describe('wordsOf', () => {
  const text = 'Before.\n\nAfter.';
  const marked = turn('c', 1, { text, textMarks: [{ at: 2, end: 7 }, { at: 8, end: text.length }] });

  it('gives a split turn’s head what it wrote before the cut, its tail the rest (BLG-45)', () => {
    expect(wordsOf(marked, { side: 'head', cut: 5 })).toBe('Before.');
    expect(wordsOf(marked, { side: 'tail', cut: 5 })).toBe('After.');
    expect(wordsOf(marked, { side: 'head', cut: 9 })).toBe(text);
    expect(wordsOf(marked, { side: 'tail', cut: 9 })).toBe('');
  });

  it('a whole card has all its words, a live part none', () => {
    expect(wordsOf(marked, undefined)).toBe(text);
    expect(wordsOf(marked, { side: 'live', cut: 1 })).toBe('');
  });

  it('words it can’t place in time are the tail’s', () => {
    expect(wordsOf(turn('c', 1, { text }), { side: 'head', cut: 9 })).toBe('');
    expect(wordsOf(turn('c', 1, { text }), { side: 'tail', cut: 9 })).toBe(text);
    expect(wordsOf(turn('c', 1, { text: 'Rewritten', textMarks: [{ at: 2, end: 7 }] }), { side: 'tail', cut: 9 })).toBe('Rewritten');
  });
});

describe('marksOf', () => {
  it('marks each stretch Claude writes with its time', () => {
    const first = marksOf('', undefined, 'One.', 2);
    expect(first).toEqual([{ at: 2, end: 4 }]);
    expect(marksOf('One.', first, 'One.\n\nTwo.', 5)).toEqual([{ at: 2, end: 4 }, { at: 5, end: 10 }]);
  });

  it('an answer that’s the end of what it said keeps that end’s marks', () => {
    const marks = [{ at: 2, end: 4 }, { at: 5, end: 10 }];
    expect(marksOf('One.\n\nTwo.', marks, 'Two.', undefined)).toEqual([{ at: 5, end: 4 }]);
    expect(marksOf('One.\n\nTwo.', marks, 'One.\n\nTwo.', undefined)).toBe(marks);
  });

  it('leaves words it can’t place unmarked', () => {
    expect(marksOf('One.', [{ at: 2, end: 4 }], 'Other words', undefined)).toBeUndefined();
    expect(marksOf('Old words', undefined, 'Old words\n\nNew.', 5)).toBeUndefined();
  });

  it('the store keeps them as Claude writes, and ends background work with a time', () => {
    const store = new Store(initialState('room', 'auto'));
    const ev = (event: 'started' | 'text' | 'sub' | 'done', text: string, ts: number) => store.dispatch({ type: 'agent_event', owner: 'me', requestId: 'r', requester: 'me', event, text, ts, channel: 'ws:1' });
    ev('started', '', 1);
    ev('text', 'Looking.', 2);
    ev('sub', JSON.stringify({ id: 'bg', phase: 'start', title: 'npm test', kind: 'background' }), 3);
    ev('sub', JSON.stringify({ id: 'bg', phase: 'done' }), 4);
    ev('text', 'Found it.', 6);
    ev('done', 'Found it.', 7);
    const card = store.getState().log.find((l): l is Agent => l.type === 'agent')!;
    expect(card.text).toBe('Found it.');
    expect(card.textMarks).toEqual([{ at: 6, end: 9 }]);
    expect(card.subagents[0]).toMatchObject({ status: 'done', endedAt: 4 });
  });
});
