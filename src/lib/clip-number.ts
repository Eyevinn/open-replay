import type { DocumentScope } from 'nano';
import { isConflict, isNotFound } from '../db/index.js';
import { counterId } from '../db/library-types.js';

/**
 * The next clip number of a group. A counter document per group; a 409 means another create got in first, so retry. A delete never lowers it.
 * Shared by the clip routes and the import job, so both number a group's clips from one counter.
 */
export async function nextClipNumber(docs: DocumentScope<Record<string, unknown>>, groupId: string): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt++) {
    let cur: Record<string, unknown> | undefined;
    try {
      cur = await docs.get(counterId(groupId));
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
    const n = (cur ? Number(cur['n']) : 0) + 1;
    try {
      await docs.insert({ ...(cur ?? { _id: counterId(groupId) }), n, type: 'counter' } as never);
      return n;
    } catch (err) {
      if (!isConflict(err)) throw err;
    }
  }
  throw new Error('could not number the clip, too many concurrent creates');
}
