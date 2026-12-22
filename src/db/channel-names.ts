import type { DocumentScope } from 'nano';
import { isConflict, isNotFound, type Db } from './index.js';

/** The longest name a track can have, after trimming (#254). */
export const CHANNEL_NAME_MAX = 24;

/** The operator's names for one camera's audio channels: one document per stream, keyed by channel index. */
export interface ChannelNamesDoc {
  /** `channel-names:<stream id>`. */
  _id: string;
  _rev?: string;
  type: 'channel-names';
  streamId: string;
  names: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

const docId = (streamId: string) => `channel-names:${streamId}`;
const scope = (db: Db) => db.docs as unknown as DocumentScope<ChannelNamesDoc>;

/** Every saved name, by stream id and then channel index. */
export async function allChannelNames(db: Db): Promise<Map<string, Record<string, string>>> {
  const found = await scope(db).find({ selector: { type: 'channel-names', createdAt: { $gt: null } }, limit: 100_000 });
  return new Map(found.docs.map((d) => [d.streamId, d.names]));
}

/** Saves one channel's name; an empty name clears it. Retries when another save of the same camera got in first. */
export async function setChannelName(db: Db, streamId: string, index: number, name: string): Promise<void> {
  const docs = scope(db);
  for (let attempt = 0; attempt < 50; attempt++) {
    let cur: ChannelNamesDoc | undefined;
    try {
      cur = await docs.get(docId(streamId));
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
    const names = { ...cur?.names };
    if (name) names[String(index)] = name;
    else delete names[String(index)];
    const now = new Date().toISOString();
    try {
      await docs.insert({ ...(cur ?? { _id: docId(streamId), type: 'channel-names', streamId, createdAt: now }), names, updatedAt: now });
      return;
    } catch (err) {
      if (!isConflict(err)) throw err;
    }
  }
  throw new Error('could not save the name, too many concurrent saves');
}
