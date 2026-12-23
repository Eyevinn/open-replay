import { isImported } from './imported.js';
import { TamsHttpError, type TamsClient } from './tams.js';
import { withTimeout } from './take.js';

/** One audio channel of a camera: its 0-based index among the multi flow's audio members, and its label (the member's role; may be empty). */
export interface AudioChannel {
  index: number;
  label: string;
}

/** A recorded stream found in the store: a TAMS flow with the extent of its segments. */
export interface Stream {
  id: string;
  label: string;
  tags: Record<string, string>;
  /** For example "1080p50", else the container. */
  format: string;
  hasAudio: boolean;
  /** The camera's audio channels, in the order of the multi flow's audio members (ADR-0022). Empty when it has none. */
  channels: AudioChannel[];
  /** When the first segment starts, epoch ms. */
  startedAt: number;
  /** When the last segment ends, epoch ms. `null` while the stream is still being written. */
  endedAt: number | null;
  /** How far the newest segment is behind the clock while live, in ms. */
  lagMs: number;
}

/** A TAMS rate, as an exact fraction: 30000/1001 stays 30000/1001. No denominator means 1. */
export interface Rational {
  numerator: number;
  denominator?: number;
}

export interface Flow {
  id: string;
  label?: string;
  description?: string;
  tags?: Record<string, string>;
  codec?: string;
  container?: string;
  frame_width?: number;
  frame_height?: number;
  frame_rate?: Rational;
  essence_parameters?: { frame_width?: number; frame_height?: number; frame_rate?: Rational };
  flow_collection?: { id: string; role?: string; container_mapping?: { audio_track?: unknown } }[];
}

/**
 * Whether a flow carries audio: a multi-flow whose collection has a member with an `audio_track` container mapping.
 * The member's role is its label (`SRC`, `PGM`, ...), so the role text is never matched. A single video flow has none.
 */
export function flowHasAudio(f: Pick<Flow, 'flow_collection'>): boolean {
  return (f.flow_collection ?? []).some((m) => m.container_mapping?.audio_track !== undefined);
}

/**
 * The audio channels of a flow: its collection members that map an audio track, numbered 0, 1, ... in collection order. The member's role is
 * only the label and is never matched on (ADR-0022).
 */
export function flowAudioChannels(f: Pick<Flow, 'flow_collection'>): AudioChannel[] {
  return (f.flow_collection ?? [])
    .filter((m) => m.container_mapping?.audio_track !== undefined)
    .map((m, index) => ({ index, label: typeof m.role === 'string' ? m.role : '' }));
}

/** The channels of a camera, or `null` when its flow cannot be read (the caller decides what that means). */
export async function streamChannels(tams: TamsClient, id: string): Promise<AudioChannel[] | null> {
  try {
    return flowAudioChannels(await tams.get<Flow>(`/flows/${id}`));
  } catch {
    return null;
  }
}
/** The most audio tracks the program output carries: Strom's cap on a replay player's tracks. */
export const MAX_AUDIO_TRACKS = 8;

/**
 * The highest channel count among these cameras, at most `MAX_AUDIO_TRACKS`: how many tracks the program output carries (#268).
 * A camera whose flow cannot be read in `timeoutMs` does not count, and is named in `unread`.
 */
export async function highestChannelCount(tams: TamsClient, ids: string[], timeoutMs: number): Promise<{ count: number; unread: string[] }> {
  const channels = await Promise.all(ids.map((id) => withTimeout(streamChannels(tams, id), timeoutMs, `Reading flow ${id}`).catch(() => null)));
  return {
    count: Math.min(MAX_AUDIO_TRACKS, Math.max(0, ...channels.map((c) => c?.length ?? 0))),
    unread: ids.filter((_, i) => channels[i] === null),
  };
}
/** The id of a multi flow's video member (the first one whose role starts with `video`), if it has one. */
export function videoMemberId(f: Pick<Flow, 'flow_collection'>): string | undefined {
  return (f.flow_collection ?? []).find((m) => (m.role ?? '').startsWith('video'))?.id;
}

/** The picture of a camera. A value the store does not have is left out. */
export interface VideoParameters {
  frameWidth?: number;
  frameHeight?: number;
  frameRate?: Rational;
}

/**
 * A camera's picture size and frame rate. Each value is the flow's top-level one, else its `essence_parameters`, else the
 * `essence_parameters` of its video member (a camera recorded by Open Live, #270). `findFlow` gets the member, from a list already
 * read or from the store; what it throws is passed on. It is not asked when the flow has all the values itself.
 */
export async function videoParameters(f: Flow, findFlow: (id: string) => Flow | undefined | Promise<Flow | undefined>): Promise<VideoParameters> {
  const frameWidth = f.frame_width ?? f.essence_parameters?.frame_width;
  const frameHeight = f.frame_height ?? f.essence_parameters?.frame_height;
  const frameRate = f.frame_rate ?? f.essence_parameters?.frame_rate;
  const memberId = frameWidth !== undefined && frameHeight !== undefined && frameRate !== undefined ? undefined : videoMemberId(f);
  const member = memberId === undefined ? undefined : (await findFlow(memberId))?.essence_parameters;
  return { frameWidth: frameWidth ?? member?.frame_width, frameHeight: frameHeight ?? member?.frame_height, frameRate: frameRate ?? member?.frame_rate };
}

interface Segment {
  timerange: string;
}

/** `[1764165000:0_1764165001:0)` as start and end in epoch ms. */
export function parseTimerange(tr: string): { start: number; end: number } | null {
  const m = /^[[(]?(-?\d+):(\d+)(?:_(-?\d+):(\d+))?/.exec(tr);
  if (!m) return null;
  const start = Number(m[1]) * 1000 + Number(m[2]) / 1e6;
  return { start, end: m[3] !== undefined ? Number(m[3]) * 1000 + Number(m[4]) / 1e6 : start };
}

/** A flow's oldest and newest segment (each list is empty when the flow has none). */
function firstAndLastSegments(tams: TamsClient, id: string): Promise<[Segment[], Segment[]]> {
  return Promise.all([
    tams.get<Segment[]>(`/flows/${id}/segments?limit=1`),
    tams.get<Segment[]>(`/flows/${id}/segments?limit=1&reverse_order=true`),
  ]);
}

/** `[1764165000:0_1764165001:500)` (seconds:nanoseconds) as start and end in whole nanoseconds, exact (no float). */
export function parseTimerangeNs(tr: string): { start: bigint; end: bigint } | null {
  const m = /^[[(]?(-?\d+):(\d+)(?:_(-?\d+):(\d+))?/.exec(tr);
  if (!m) return null;
  const ns = (sec: string, frac: string) => BigInt(sec) * 1_000_000_000n + BigInt(frac) * (sec.startsWith('-') ? -1n : 1n);
  const start = ns(m[1]!, m[2]!);
  return { start, end: m[3] !== undefined ? ns(m[3], m[4]!) : start };
}

/** What a flow's own segments span, in ns. `null` when it has none. */
async function segmentExtentNs(tams: TamsClient, id: string): Promise<{ start: bigint; end: bigint } | null> {
  const [first, last] = await firstAndLastSegments(tams, id);
  const a = first[0] && parseTimerangeNs(first[0].timerange);
  const b = last[0] && parseTimerangeNs(last[0].timerange);
  return a && b ? { start: a.start, end: b.end } : null;
}

/**
 * What the members of a multi flow span together, in ns: from the earliest start to the latest end. This is the shape of an MP4
 * recording (#273): the segments are on the video and audio flows and the multi flow has none. `null` when it
 * has no members, none holds segments, or its video member holds none.
 */
async function memberExtentNs(tams: TamsClient, id: string): Promise<{ start: bigint; end: bigint } | null> {
  const members = (await tams.get<Flow>(`/flows/${id}`)).flow_collection ?? [];
  const held = await Promise.all(members.map(async (m) => ({ video: (m.role ?? '').startsWith('video'), extent: await segmentExtentNs(tams, m.id) })));
  // Sound without picture is not something to replay.
  if (held.some((m) => m.video && !m.extent)) return null;
  return held.flatMap((m) => m.extent ?? []).reduce<{ start: bigint; end: bigint } | null>(
    (all, e) => (all ? { start: e.start < all.start ? e.start : all.start, end: e.end > all.end ? e.end : all.end } : e),
    null,
  );
}

/**
 * What a stream holds, in ns: from its first segment's start to its last segment's end. A flow with no segments of its own is read
 * from its members. `null` when there are no segments or the flow does not exist (the store answers 404). Any other failure
 * throws, so a caller can tell "gone" from "cannot be read".
 */
export async function streamExtentNs(tams: TamsClient, id: string): Promise<{ start: bigint; end: bigint } | null> {
  try {
    return (await segmentExtentNs(tams, id)) ?? (await memberExtentNs(tams, id));
  } catch (err) {
    if (err instanceof TamsHttpError && err.status === 404) return null;
    throw err;
  }
}

/** The label of a flow, or `null` when it cannot be read. */
export async function streamLabel(tams: TamsClient, id: string): Promise<string | null> {
  try {
    const f = await tams.get<Flow>(`/flows/${id}`);
    return f.label || f.description || null;
  } catch {
    return null;
  }
}

function formatOf(f: Flow, { frameHeight, frameRate }: VideoParameters): string {
  if (frameHeight) {
    const fps = frameRate ? Math.round(frameRate.numerator / (frameRate.denominator || 1)) : '';
    return `${frameHeight}p${fps}`;
  }
  return f.container?.split('/').pop() ?? f.codec?.split('/').pop() ?? 'media';
}

/** A stream counts as still being written while its newest segment ends within this much of the clock. */
export const LIVE_WITHIN_MS = 15_000;

async function toStream(tams: TamsClient, f: Flow, byId: ReadonlyMap<string, Flow>, now: number): Promise<Stream | null> {
  const [first, last] = await firstAndLastSegments(tams, f.id);
  const a = first[0] && parseTimerange(first[0].timerange);
  const b = last[0] && parseTimerange(last[0].timerange);
  // A flow with no segments holds nothing to replay.
  if (!a || !b) return null;
  const live = now - b.end < LIVE_WITHIN_MS;
  return {
    id: f.id,
    label: f.label || f.description || f.id.slice(0, 8),
    tags: f.tags ?? {},
    format: formatOf(f, await videoParameters(f, (id) => byId.get(id))),
    hasAudio: flowHasAudio(f),
    channels: flowAudioChannels(f),
    startedAt: a.start,
    endedAt: live ? null : b.end,
    lagMs: live ? Math.max(0, now - b.end) : 0,
  };
}

/** Every flow of the store that has recordings, newest first. An imported stream (`isImported`) is not a camera and is left out. */
export async function listStreams(tams: TamsClient, now = Date.now()): Promise<Stream[]> {
  const flows = await tams.get<Flow[]>('/flows');
  const byId = new Map(flows.map((f) => [f.id, f]));
  const streams = await Promise.all(flows.filter((f) => !isImported(f)).map((f) => toStream(tams, f, byId, now)));
  return streams.flatMap((s) => s ?? []).sort((x, y) => y.startedAt - x.startedAt || x.label.localeCompare(y.label));
}
