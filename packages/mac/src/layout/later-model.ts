import type { Workspace } from '../../../../src/workspaces/types.js';

/** When each of your conversations put off till later (Remind Me Later) reminds you, by id: from your records (core/triage). */
export type Later = ReadonlyMap<string, number>;

/** Conversations put off till later (Remind Me Later, BLG-748), soonest reminder first. */
export const laterOf = (later: Later, list: readonly Workspace[]): Workspace[] => list.filter((w) => later.has(w.id)).sort((a, b) => later.get(a.id)! - later.get(b.id)!);

/** Not put off: what the list shows in its place. */
export const notLater = (later: Later, w: Workspace): boolean => !later.has(w.id);
