import type { DocumentScope } from 'nano';
import { isConflict, type Db } from '../db/index.js';
import type { ReplaySetDoc } from '../db/replay-set-types.js';
import { baseGroupOf, groupIdOfSide, isPrvGroup, type Screen, type Side } from './replay-flow.js';

/**
 * PGM and PRV are roles, not groups (ADR-0019). A replay has two physical groups, `a` and `b`, and `onAir` says which one is PGM. The Studio
 * and every route keep addressing the screens: `<id>` is the PGM screen, `<id>-prv` the PRV screen. This module is the one place that maps a
 * screen to the group that holds the role, and back. A Take flips `onAir`.
 */

export const otherSide = (side: Side): Side => (side === 'a' ? 'b' : 'a');

/** The screen an id addresses: the one with the `-prv` suffix is PRV, any other is PGM. */
export const screenOfId = (groupId: string): Screen => (isPrvGroup(groupId) ? 'prv' : 'pgm');

/** The group that holds a screen's role: PGM is the group on air, PRV the other. */
export const sideOfScreen = (screen: Screen, onAir: Side): Side => (screen === 'pgm' ? onAir : otherSide(onAir));

/** The screen a group is on now. */
export const screenOfSide = (side: Side, onAir: Side): Screen => (side === onAir ? 'pgm' : 'prv');

export interface Resolved {
  /** The replay's id: what the screens' ids are made from. */
  base: string;
  /** The screen the caller addressed. */
  screen: Screen;
  /** The group that screen shows now. */
  side: Side;
  /** That group's id, as `replayGroupOf` and `clipGroupOf` take it: `<id>` for a, `<id>-prv` for b. */
  groupId: string;
  onAir: Side;
}

/** Map the id a caller used (a screen's) to the physical group that holds the role, given the group on air. */
export function resolveScreen(screenId: string, onAir: Side): Resolved {
  const base = baseGroupOf(screenId);
  const screen = screenOfId(screenId);
  const side = sideOfScreen(screen, onAir);
  return { base, screen, side, groupId: groupIdOfSide(base, side), onAir };
}

/** The same mapping from the physical side: the id of the screen it is on now. Used to turn what Strom reports about a group back into a screen. */
export const screenIdOfSide = (base: string, side: Side, onAir: Side): string => (screenOfSide(side, onAir) === 'pgm' ? base : groupIdOfSide(base, 'b'));

/** The group on air, read from the replay's document. `a` when there is no database, no such document, or an older one without the field. */
export async function readOnAir(db: Db | undefined, base: string): Promise<Side> {
  if (!db) return 'a';
  try {
    const doc = await (db.docs as unknown as DocumentScope<ReplaySetDoc>).get(base);
    return doc.type === 'replay-set' && doc.onAir === 'b' ? 'b' : 'a';
  } catch {
    // A group with no set behind it (a test, or a deleted set) is read as `a`: a status never fails because of this.
    return 'a';
  }
}

/** `resolveScreen` for the id a route was called with, reading `onAir` first. */
export async function resolveRoles(db: Db | undefined, screenId: string): Promise<Resolved> {
  return resolveScreen(screenId, await readOnAir(db, baseGroupOf(screenId)));
}

/** Keep `onAir` in the replay's document, when it differs. Without a database, or for a document that is not a replay set, nothing is written. Retries a conflict twice. */
export async function writeOnAir(db: Db | undefined, base: string, onAir: Side): Promise<void> {
  if (!db) return;
  const docs = db.docs as unknown as DocumentScope<ReplaySetDoc>;
  for (let attempt = 0; ; attempt++) {
    try {
      const cur = await docs.get(base);
      if (cur.type !== 'replay-set' || (cur.onAir === 'b' ? 'b' : 'a') === onAir) return;
      await docs.insert({ ...cur, onAir });
      return;
    } catch (err) {
      if (!isConflict(err) || attempt >= 2) throw err;
    }
  }
}
