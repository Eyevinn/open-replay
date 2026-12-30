import type { DocumentScope } from 'nano';
import { isNotFound, type Db } from '../db/index.js';
import type { ClipEndAction, LayersOn, ReplaySetDoc } from '../db/replay-set-types.js';

/** "At clip end" of a replay set (ADR-0025), read from its document: `freeze` when it was never set, or there is no such set. */
export async function readClipEndAction(db: Db, base: string): Promise<ClipEndAction> {
  try {
    const doc = await (db.docs as unknown as DocumentScope<ReplaySetDoc>).get(base);
    return (doc.type === 'replay-set' && doc.clipEndAction) || 'freeze';
  } catch (err) {
    if (isNotFound(err)) return 'freeze';
    throw err;
  }
}

/** The graphic layers of a replay set that were turned on, or null. */
export async function readLayersOn(db: Db, base: string): Promise<LayersOn | null> {
  try {
    const doc = await (db.docs as unknown as DocumentScope<ReplaySetDoc>).get(base);
    return (doc.type === 'replay-set' && doc.layersOn) || null;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}
