import { parseTimerangeNs, streamExtentNs, streamLabel } from './streams.js';
import type { TamsClient } from './tams.js';

/**
 * Whether the store still holds what a clip needs, and where its recording has a hole. Shared by playing a playlist (`routes/playlist-play.ts`)
 * and exporting it (`playlist-export.ts`): ADR-0023 decision 2, the file means what playback means, so it is refused for the same reasons.
 * What is held is the store's own business (retention, ADR-0020): this only reads it.
 */

/** One entry's need: a stream and the range of it that is played. */
export interface Playable {
  name: string;
  streamId: string;
  inT: string;
  outT: string;
}

/** What a stream holds (`null`: it has no footage or is gone), as `streamExtentNs` reads it. */
export type Extent = { start: bigint; end: bigint } | null;

/** The first entry that cannot be played, and what its stream holds then. */
export interface RangeRefusal<P extends Playable = Playable> {
  item: P;
  extent: Extent;
}

export interface RangeCheckOptions {
  /** How far past the end of the stream an out point may be and still be waited for, in ms. */
  liveEdgeWaitMs: number;
  /** How often the extent is read again while waiting, in ms. */
  liveEdgePollMs: number;
}

/**
 * Every item's stream must exist and hold the clip's own range. Returns the first item that does not, or `null`. A stream that cannot be read
 * (token, network, 5xx) skips the check for its items.
 *
 * A clip made at the live edge can end a few seconds after what the store holds yet, because recording lags the camera. When its in point is
 * inside the stream and its out point is at most `liveEdgeWaitMs` past the end, the extent is read again every `liveEdgePollMs` until the footage
 * is there or `liveEdgeWaitMs` has passed. Any other clip outside the range (in point before the start, out point further past the end, no
 * stream) is refused at once.
 */
export async function findRangeRefusal<P extends Playable>(client: TamsClient, playable: P[], opts: RangeCheckOptions): Promise<RangeRefusal<P> | null> {
  type Ext = Extent | 'unknown';
  const readExtents = async (ids: string[]) =>
    new Map<string, Ext>(await Promise.all(ids.map(async (id) => [id, await streamExtentNs(client, id).catch(() => 'unknown' as const)] as const)));
  const ids = [...new Set(playable.map((p) => p.streamId))];
  const waitNs = BigInt(opts.liveEdgeWaitMs) * 1_000_000n;
  /** `ok`, `wait` (out point just past the end) or `refuse`, for one item against the extents read. */
  const verdict = (p: P, ext: Ext | undefined): 'ok' | 'wait' | 'refuse' => {
    if (ext === 'unknown' || ext === undefined) return 'ok';
    if (ext === null || BigInt(p.inT) < ext.start) return 'refuse';
    const outT = BigInt(p.outT);
    if (outT <= ext.end) return 'ok';
    return outT - ext.end <= waitNs ? 'wait' : 'refuse';
  };
  const refusal = (p: P, ext: Ext | undefined): RangeRefusal<P> => ({ item: p, extent: ext === 'unknown' || ext === undefined ? null : ext });
  /** The first item that is not fine against `extents` and, if `only`, is refused outright. */
  const firstBad = (extents: Map<string, Ext>, only?: 'refuse') => {
    for (const p of playable) {
      const v = verdict(p, extents.get(p.streamId));
      if (v === 'refuse' || (v === 'wait' && !only)) return p;
    }
    return null;
  };
  const waiting = (extents: Map<string, Ext>) => ids.filter((id) => playable.some((p) => p.streamId === id && verdict(p, extents.get(id)) === 'wait'));

  let extents = await readExtents(ids);
  const hard = firstBad(extents, 'refuse');
  if (hard) return refusal(hard, extents.get(hard.streamId));
  if (!firstBad(extents)) return null;

  // Something is just past the end: wait for the store to catch up.
  const deadline = Date.now() + opts.liveEdgeWaitMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, Math.min(opts.liveEdgePollMs, Math.max(0, deadline - Date.now()))));
    extents = new Map([...extents, ...(await readExtents(waiting(extents)))]);
    const refused = firstBad(extents, 'refuse');
    if (refused) return refusal(refused, extents.get(refused.streamId));
    if (!firstBad(extents)) return null;
  }
  // Timed out: read once more so the message shows the range as it is now.
  extents = new Map([...extents, ...(await readExtents(waiting(extents)))]);
  const bad = firstBad(extents);
  return bad ? refusal(bad, extents.get(bad.streamId)) : null;
}

/** The message playing a playlist refuses with. */
export async function playRefusalMessage(client: TamsClient, r: RangeRefusal): Promise<string> {
  const l = await streamLabel(client, r.item.streamId);
  const label = l ? `"${l}" (${r.item.streamId})` : r.item.streamId;
  if (r.extent === null) return `Clip "${r.item.name}" cannot play: its source ${label} no longer exists or has no footage.`;
  const iso = (ns: bigint) => new Date(Number(ns / 1_000_000n)).toISOString();
  return `Clip "${r.item.name}" cannot play: its range is outside what source ${label} holds (${iso(r.extent.start)} to ${iso(r.extent.end)}).`;
}

/** TAI runs ahead of UTC by this much (leap seconds), in ns. The store's times are TAI. */
export const TAI_AHEAD_OF_UTC_NS = 37_000_000_000n;

/** A store time (TAI, ns) as `HH:MM:SS UTC`, the way an operator reads a clock. */
export function utcClock(taiNs: bigint): string {
  const ms = Number((taiNs - TAI_AHEAD_OF_UTC_NS) / 1_000_000n);
  return `${new Date(ms).toISOString().slice(11, 19)} UTC`;
}

/** The message an export refuses with, for a range the store does not hold (the footage is gone past retention, or never came). */
export function exportRefusalMessage(r: RangeRefusal): string {
  const { item, extent } = r;
  if (extent === null || BigInt(item.inT) < extent.start) return `Clip "${item.name}": its media is no longer stored.`;
  return `Clip "${item.name}": its media ends at ${utcClock(extent.end)}, before the clip's Out point.`;
}

/** The store's timerange text for `[start, end)` in ns. */
export const timerangeOf = (start: bigint, end: bigint): string => {
  const part = (ns: bigint) => `${ns / 1_000_000_000n}:${ns % 1_000_000_000n}`;
  return `[${part(start)}_${part(end)})`;
};

/** Cap of segments read for one entry's range (a 10 minute export holds a few hundred). */
const SEGMENT_LIMIT = 5000;

/**
 * The first hole in a stream's recording inside `[inT, outT)`: the first two consecutive segments whose timeranges leave more than `maxGapNs`
 * between them. Returns where the media is missing from (TAI, ns), or `null` when there is none or the segments cannot be read.
 */
export async function findGapNs(client: Pick<TamsClient, 'get'>, streamId: string, inT: string, outT: string, maxGapNs: bigint): Promise<bigint | null> {
  let segments: { timerange: string }[];
  try {
    segments = await client.get<{ timerange: string }[]>(`/flows/${streamId}/segments?timerange=${encodeURIComponent(timerangeOf(BigInt(inT), BigInt(outT)))}&limit=${SEGMENT_LIMIT}`);
  } catch {
    return null;
  }
  const ranges = (Array.isArray(segments) ? segments : []).flatMap((s) => parseTimerangeNs(s.timerange) ?? []).sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  let end: bigint | undefined;
  for (const r of ranges) {
    if (end !== undefined && r.start - end > maxGapNs) return end;
    if (end === undefined || r.end > end) end = r.end;
  }
  return null;
}
