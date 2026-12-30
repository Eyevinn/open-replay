import type { DocumentScope } from 'nano';
import { isNotFound, type Db } from '../db/index.js';
import type { GraphicDoc } from '../db/graphic-types.js';
import type { ReplaySetDoc } from '../db/replay-set-types.js';
import type { LayerAddresses } from './graphics-keyer.js';

export async function loadGraphic(db: Db, id: string): Promise<GraphicDoc | null> {
  try {
    const doc = await (db.docs as unknown as DocumentScope<GraphicDoc>).get(id);
    return doc.type === 'graphic' ? doc : null;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/** The addresses of the graphics a replay set has on its layers, read now. A graphic that is no longer there leaves its layer empty. */
export async function layerAddresses(db: Db, setId: string): Promise<LayerAddresses> {
  const set = await (db.docs as unknown as DocumentScope<ReplaySetDoc>).get(setId);
  const out: LayerAddresses = {};
  for (const [layer, id] of [[1, set.dsk1], [2, set.dsk2]] as const) {
    const graphic = id ? await loadGraphic(db, id) : null;
    if (graphic) out[layer] = graphic.address;
  }
  return out;
}
