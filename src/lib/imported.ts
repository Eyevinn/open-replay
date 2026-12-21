import type { TamsClient } from './tams.js';

/**
 * The flow tag that marks a stream Open Replay imported into a group's store (a file made into a clip), as against a camera recorded
 * live. The name has no dot, because the gateway reads a dot in a tag name as a path separator (ADR-0012). It is the only tag Open Replay
 * reads for this, and the only thing that lets it delete from a store: a flow without it is never deleted.
 */
export const IMPORTED_TAG = 'openreplay_imported';
export const IMPORTED_TAG_VALUE = 'true';

/** `name=value`, the form a tag filter and Strom's TAMS Output take. */
export const IMPORTED_TAG_FILTER = `${IMPORTED_TAG}=${IMPORTED_TAG_VALUE}`;

/** Whether a flow carries the marker of an imported stream. */
export function isImported(flow: { tags?: Record<string, string> | null | undefined }): boolean {
  return flow.tags?.[IMPORTED_TAG] === IMPORTED_TAG_VALUE;
}

/** What the clip check needs of the library's database: `find` with equality selectors. */
export interface ClipFinder {
  find(query: { selector: Record<string, unknown>; limit?: number }): Promise<{ docs: unknown[] }>;
}

/** Whether any clip, of any group, has this stream as its camera. */
export async function streamHasClips(docs: ClipFinder, streamId: string): Promise<boolean> {
  const res = await docs.find({ selector: { type: 'clip', streamId, createdAt: { $gt: null } }, limit: 1 });
  return res.docs.length > 0;
}

/**
 * Deletes an imported stream (its flow and its member flows) from the store when no clip uses it. Returns whether it deleted.
 * A stream that does not carry the marker is left alone, and so is one a clip still uses. Used when the last clip of a stream is
 * deleted, and for a failed import that made a flow and no clip.
 */
export async function deleteStreamIfUnused(tams: Pick<TamsClient, 'deleteImportedFlow'>, docs: ClipFinder, streamId: string): Promise<boolean> {
  if (await streamHasClips(docs, streamId)) return false;
  return tams.deleteImportedFlow(streamId);
}
