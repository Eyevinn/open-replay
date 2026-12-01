import type { CameraEdit, CameraReport, Selector, SetReport } from '../db/replay-set-types.js';
import { MAX_CAMERAS } from './replay-flow.js';
import { parseTimerange } from './streams.js';

/** What the resolver needs of a TAMS store: GET a path, throw on a non-2xx answer (as `TamsClient` does). */
export interface StoreReader {
  get<T>(path: string): Promise<T>;
}

interface TamsFlow {
  id: string;
  format?: string;
  label?: string;
  tags?: Record<string, string>;
  codec?: string;
  essence_parameters?: { frame_width?: number; frame_height?: number };
  flow_collection?: { id: string; role?: string }[];
}
interface Segment {
  timerange: string;
}

/** A camera found for a set: one TAMS flow (a multi-flow with its video and audio, or a single video flow). */
export interface Camera {
  /** Stable name of the camera slot: the `angle` tag, else Open Live's `openlive-source`, else the flow id. */
  key: string;
  label: string;
  flowId: string;
  /** For ordering: the pad number of an `angle` of `video_in_N`, else Open Live's `openlive-input`. Pads rank before inputs. */
  pad: number | null;
  /** Open Live's `openlive-input`, for ordering when not every camera has a pad. */
  input: number | null;
  /** An endpoint that could not be read, so the check can say why. */
  missing?: 'not_found' | 'gateway_unreachable';
}

/** A stream counts as stale when its newest segment ends this much before the newest of the other cameras'. */
export const STALE_AFTER_MS = 30_000;

const isMulti = (f: TamsFlow) => f.format?.endsWith(':multi') ?? false;
const isVideo = (f: TamsFlow) => f.format?.endsWith(':video') ?? false;
/** The gateway's `the store answered 404 for ...` as a status. */
const statusOf = (err: unknown) => /answered (\d{3})/.exec(err instanceof Error ? err.message : String(err))?.[1];
const enc = encodeURIComponent;

const padOf = (tags: Record<string, string> | undefined) => {
  const m = /^video_in_(\d+)$/.exec(tags?.['angle'] ?? '');
  return m ? Number(m[1]) : null;
};
const inputOf = (tags: Record<string, string> | undefined) => {
  const v = tags?.['openlive-input'];
  return v !== undefined && /^\d+$/.test(v) ? Number(v) : null;
};
/** The camera key (ADR-0008): the `angle` tag, else `openlive-source`, else the flow id. */
const keyOf = (f: TamsFlow) => f.tags?.['angle'] || f.tags?.['openlive-source'] || f.id;

function cameraOf(f: TamsFlow, edits: Record<string, CameraEdit>): Camera {
  const key = keyOf(f);
  return { key, label: edits[key]?.label ?? f.tags?.['source_name'] ?? f.label ?? f.id.slice(0, 8), flowId: f.id, pad: padOf(f.tags), input: inputOf(f.tags) };
}

/** A tag filter for the gateway: it reads a dot in the name as a path separator, so each dot is escaped (ADR-0008). */
const tagFilter = (tag: string) => {
  const at = tag.indexOf('=');
  return `tag.${enc(tag.slice(0, at).replaceAll('.', '\\.'))}=${enc(tag.slice(at + 1))}`;
};

/**
 * Flows named one by one can share a key: two recordings of `video_in_0` from different productions. A key names one camera slot
 * (edits are kept under it), so the later ones get the start of their flow id added, which stays the same on every look.
 */
function distinctKeys(cameras: Camera[], edits: Record<string, CameraEdit>): Camera[] {
  const seen = new Set<string>();
  return cameras.map((c) => {
    if (c.missing || !seen.has(c.key)) {
      seen.add(c.key);
      return c;
    }
    const key = `${c.key}~${c.flowId.slice(0, 8)}`;
    seen.add(key);
    return { ...c, key, label: edits[key]?.label ?? c.label };
  });
}

/** The newest segment's end, epoch ms, or null when the flow holds none. */
async function newestEnd(store: StoreReader, flowId: string): Promise<number | null> {
  const last = await store.get<Segment[]>(`/flows/${flowId}/segments?limit=1&reverse_order=true`);
  const tr = last[0] && parseTimerange(last[0].timerange);
  return tr ? tr.end : null;
}

/**
 * Finds the cameras of a set in the store: the flows with all of the set's tags, or the flows
 * it names. Only a camera counts: a multi-flow, or a single video flow; audio and the members of a multi-flow do not.
 * Cameras are in pad order when they all have a pad, else in `openlive-input` order when they all have one, else by label. Throws when the store cannot be listed.
 */
export async function resolveCameras(store: StoreReader, set: { selector: Selector; cameras: Record<string, CameraEdit> }): Promise<{ cameras: Camera[]; problems: string[] }> {
  const { selector } = set;
  const problems: string[] = [];
  let found: Camera[] = [];

  if (selector.kind === 'endpoints') {
    found = await Promise.all(selector.flowIds.map(async (id): Promise<Camera> => {
      try {
        return cameraOf(await store.get<TamsFlow>(`/flows/${enc(id)}`), set.cameras);
      } catch (err) {
        return { key: id, label: set.cameras[id]?.label ?? id.slice(0, 8), flowId: id, pad: null, input: null, missing: statusOf(err) === '404' ? 'not_found' : 'gateway_unreachable' };
      }
    }));
  } else {
    const flows = await store.get<TamsFlow[]>(`/flows?${selector.tags.map(tagFilter).join('&')}`);
    const memberIds = new Set(flows.flatMap((f) => (f.flow_collection ?? []).map((m) => m.id)));
    const cameraFlows = flows.filter((f) => (isMulti(f) || isVideo(f)) && !memberIds.has(f.id));
    // One camera per key: when a key has several flows (an old and a new recording), the one with the newest footage.
    const byKey = new Map<string, TamsFlow[]>();
    for (const f of cameraFlows) byKey.set(keyOf(f), [...(byKey.get(keyOf(f)) ?? []), f]);
    for (const same of byKey.values()) {
      let pick = same[0]!;
      if (same.length > 1) {
        const ends = await Promise.all(same.map((f) => newestEnd(store, f.id).catch(() => null)));
        pick = same[ends.reduce<number>((best, e, i) => ((e ?? -1) > (ends[best] ?? -1) ? i : best), 0)]!;
      }
      found.push(cameraOf(pick, set.cameras));
    }
  }

  if (selector.kind === 'endpoints') found = distinctKeys(found, set.cameras);
  const allPads = found.length > 0 && found.every((c) => c.pad !== null);
  const allInputs = found.length > 0 && found.every((c) => c.input !== null);
  found.sort((a, b) => (allPads ? (a.pad ?? 0) - (b.pad ?? 0) : allInputs ? (a.input ?? 0) - (b.input ?? 0) : 0) || a.label.localeCompare(b.label) || a.flowId.localeCompare(b.flowId));
  if (found.length === 0) problems.push(selector.kind === 'tags' ? (selector.tags.length > 1 ? 'No stream in the store carries all of these tags.' : 'No stream in the store carries this tag.') : 'No stream was named.');
  if (found.length > MAX_CAMERAS) problems.push(`A replay has at most ${MAX_CAMERAS} cameras; this set has ${found.length}.`);
  return { cameras: found, problems };
}

interface Probe {
  width?: number;
  height?: number;
  hasVideo: boolean;
  /** When its first and its newest segment end, epoch ms. `start` is null when it could not be read. */
  start?: number | null;
  end: number | null;
}

/** The oldest segment's start, or null when the flow holds none or the store cannot say. */
async function oldestStart(store: StoreReader, flowId: string): Promise<number | null> {
  try {
    const first = await store.get<Segment[]>(`/flows/${flowId}/segments?limit=1`);
    const tr = first[0] && parseTimerange(first[0].timerange);
    return tr ? tr.start : null;
  } catch {
    return null;
  }
}

/** What one camera holds: whether it has video, its size, and when its newest segment ends. */
async function probe(store: StoreReader, flowId: string): Promise<Probe> {
  const flow = await store.get<TamsFlow>(`/flows/${enc(flowId)}`);
  let video: TamsFlow | undefined;
  if (isVideo(flow)) {
    video = flow;
  } else if (isMulti(flow)) {
    const member = (flow.flow_collection ?? []).find((m) => (m.role ?? '').startsWith('video'));
    if (member) video = await store.get<TamsFlow>(`/flows/${enc(member.id)}`);
  }
  if (!video) return { hasVideo: false, end: null };
  const [start, end] = await Promise.all([oldestStart(store, flowId), newestEnd(store, flowId)]);
  return { hasVideo: true, width: video.essence_parameters?.frame_width, height: video.essence_parameters?.frame_height, start, end };
}

/**
 * Checks every camera of a set, for a start (ADR-0006). A camera passes when it exists, holds video, has footage, and
 * is the same size as the first camera: Strom shows a camera whose size differs from the first only as a failed
 * decode. The TAMS flow metadata has the size but not the pixel format or the interlace mode, so those are not checked.
 */
export async function checkCameras(store: StoreReader, resolved: { cameras: Camera[]; problems: string[] }, now = Date.now()): Promise<SetReport> {
  const probes = await Promise.all(resolved.cameras.map(async (c): Promise<Probe | { error: 'not_found' | 'gateway_unreachable' }> => {
    if (c.missing) return { error: c.missing };
    try {
      return await probe(store, c.flowId);
    } catch (err) {
      return { error: statusOf(err) === '404' ? 'not_found' : 'gateway_unreachable' };
    }
  }));

  const first = probes.find((p): p is Probe => !('error' in p) && p.hasVideo && p.width !== undefined && p.height !== undefined);
  const newest = Math.max(-1, ...probes.map((p) => ('error' in p ? -1 : (p.end ?? -1))));
  const live = newest > 0 && now - newest < STALE_AFTER_MS;

  const cameras = resolved.cameras.map((c, i): CameraReport => {
    const base = { key: c.key, label: c.label, flowId: c.flowId };
    const p = probes[i]!;
    if ('error' in p) {
      return { ...base, ok: false, reason: p.error, message: p.error === 'not_found' ? 'The store has no such stream.' : 'The store could not be read.' };
    }
    if (!p.hasVideo) return { ...base, ok: false, reason: 'no_video', message: 'The stream holds no video.' };
    const size = { width: p.width, height: p.height };
    if (p.end === null) return { ...base, ...size, ok: false, reason: 'no_footage', message: 'The stream has no recording yet.' };
    if (first && p.width !== undefined && p.height !== undefined && (p.width !== first.width || p.height !== first.height)) {
      return { ...base, ...size, ok: false, reason: 'format_mismatch', message: `${p.width}x${p.height}, but the first camera is ${first.width}x${first.height}. Strom cannot show cameras of different sizes together.` };
    }
    return { ...base, ...size, ok: true, ...(live && newest - p.end > STALE_AFTER_MS ? { stale: true } : {}) };
  });
  // The time every camera has footage for: from the latest start to the earliest end.
  const spans = probes.flatMap((p) => (!('error' in p) && p.hasVideo && p.start != null && p.end !== null ? [{ start: p.start, end: p.end }] : []));
  const problems = [...resolved.problems];
  let overlapMs: number | undefined;
  if (spans.length > 1) {
    overlapMs = Math.min(...spans.map((x) => x.end)) - Math.max(...spans.map((x) => x.start));
    if (overlapMs <= 0) {
      problems.push('These streams were not recorded at the same time, so there is no moment all cameras have footage for.');
      overlapMs = 0;
    }
  }
  return { ok: cameras.length > 0 && problems.length === 0 && cameras.every((c) => c.ok), cameras, problems, ...(overlapMs !== undefined ? { overlapMs } : {}) };
}

/** Resolve a set and check what it found. */
export async function checkSet(store: StoreReader, set: { selector: Selector; cameras: Record<string, CameraEdit> }, now = Date.now()) {
  const resolved = await resolveCameras(store, set);
  return { resolved, report: await checkCameras(store, resolved, now) };
}
