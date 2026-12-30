import { describe, expect, it } from 'vitest';
import { initialState, reduce, type DomainState } from '../src/core/store.js';
import { initialWork, reduceWork } from '../src/core/work-store.js';
import type { PeerInfo } from '../src/protocol.js';

describe('reduceWork: terminals', () => {
  it('a tool report is kept until the terminal starts again or closes', () => {
    const report = { status: 'success', message: 'Deployed' } as const;
    const s = reduceWork(reduceWork(initialWork, { type: 'terminal', id: 't1', title: 'deploy' }), { type: 'terminal_report', id: 't1', report });
    expect(s.termReports).toEqual({ t1: report });
    expect(reduceWork(s, { type: 'terminal', id: 't1', title: 'deploy' }).termReports).toEqual({ t1: report });
    const ended = reduceWork(s, { type: 'terminal_exit', id: 't1', code: 0 });
    expect(reduceWork(ended, { type: 'terminal', id: 't1', title: 'deploy' }).termReports).toEqual({});
    expect(reduceWork(s, { type: 'terminal', id: 't1' }).termReports).toEqual({});
    expect(reduceWork(initialWork, { type: 'terminal_report', id: 'gone', report })).toBe(initialWork);
  });

  it('a tool trail is the last line it showed, cleared when it starts again or closes', () => {
    const s = reduceWork(reduceWork(initialWork, { type: 'terminal', id: 't1', title: 'deploy' }), { type: 'terminal_trail', id: 't1', line: 'Building…' });
    expect(s.termTrails).toEqual({ t1: 'Building…' });
    const ended = reduceWork(s, { type: 'terminal_exit', id: 't1', code: 0 });
    expect(reduceWork(ended, { type: 'terminal', id: 't1', title: 'deploy' }).termTrails).toEqual({});
    expect(reduceWork(s, { type: 'terminal', id: 't1' }).termTrails).toEqual({});
    expect(reduceWork(initialWork, { type: 'terminal_trail', id: 'gone', line: 'x' })).toBe(initialWork);
  });
});

describe('trust actions', () => {
  const s0 = (): DomainState => initialState('r');

  it('trust: on -> trusted, keeps full; off only takes back "trusted"', () => {
    let s = reduce(s0(), { type: 'trust', peerId: 'b', trusted: true });
    expect(s.levels.b).toBe('trusted');
    expect(reduce(s, { type: 'trust', peerId: 'b', trusted: false }).levels.b).toBe('ask');
    s = reduce(s, { type: 'trust_level', peerId: 'b', level: 'full' });
    expect(reduce(s, { type: 'trust', peerId: 'b', trusted: true }).levels.b).toBe('full');
    expect(reduce(s, { type: 'trust', peerId: 'b', trusted: false }).levels.b).toBe('full');
    const blocked = reduce(s0(), { type: 'trust_level', peerId: 'b', level: 'blocked' });
    expect(reduce(blocked, { type: 'trust', peerId: 'b', trusted: false }).levels.b).toBe('blocked');
  });

  it('full_trust: on -> full, off -> ask', () => {
    const s = reduce(s0(), { type: 'full_trust', peerId: 'b', trusted: true });
    expect(s.levels.b).toBe('full');
    expect(reduce(s, { type: 'full_trust', peerId: 'b', trusted: false }).levels.b).toBe('ask');
    const trusted = reduce(s0(), { type: 'trust_level', peerId: 'b', level: 'trusted' });
    expect(reduce(trusted, { type: 'full_trust', peerId: 'b', trusted: false }).levels.b).toBe('trusted');
  });

  it('peers prunes levels and access of people who left', () => {
    const peer = (peerId: string): PeerInfo => ({ peerId, name: peerId, agent: true, shares: [] });
    let s = reduce(s0(), { type: 'peers', peers: [peer('a'), peer('b')] });
    s = reduce(s, { type: 'trust_level', peerId: 'a', level: 'trusted' });
    s = reduce(s, { type: 'trust_level', peerId: 'b', level: 'full' });
    s = reduce(s, { type: 'access', peerId: 'a', scope: 'full' });
    s = reduce(s, { type: 'access', peerId: 'b', scope: 'folder' });
    s = reduce(s, { type: 'peers', peers: [peer('b')] });
    expect(s.levels).toEqual({ b: 'full' });
    expect(s.access).toEqual({ b: 'folder' });
    expect(reduce(s, { type: 'peers', peers: [] }).levels).toEqual({});
  });
});
