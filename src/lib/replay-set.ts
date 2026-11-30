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
  /** Stable name of the camera slot: the pad name (`video_in_N`) Open Live tags a recording with, else the flow id. */
  key: string;
  label: string;
  flowId: string;
  /** The pad number of `video_in_N`, for ordering. */
  pad: number | null;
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

function cameraOf(f: TamsFlow, edits: Record<string, CameraEdit>): Camera {
  const key = f.tags?.['angle'] || f.id;
  return { key, label: edits[key]?.label ?? f.tags?.['source_name'] ?? f.label ?? f.id.slice(0, 8), flowId: f.id, pad: padOf(f.tags) };
}

/** The newest segment's end, epoch ms, or null when the flow holds none. */
async function newestEnd(store: StoreReader, flowId: string): Promise<number | null> {
  const last = await store.get<Segment[]>(`/flows/${flowId}/segments?limit=1&reverse_order=true`);
  const tr = last[0] && parseTimerange(last[0].timerange);
  return tr ? tr.end : null;
}

/**
 * Finds the cameras of a set in the store: the flows tagged `production=<id>` or with the set's tag, or the flows
 * it names. Only a camera counts: a multi-flow, or a single video flow; audio and the members of a multi-flow do not.
 * Cameras are in pad order when they all have a pad, else by label. Throws when the store cannot be listed.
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
        return { key: id, label: set.cameras[id]?.label ?? id.slice(0, 8), flowId: id, pad: null, missing: statusOf(err) === '404' ? 'not_found' : 'gateway_unreachable' };
      }
    }));
  } else {
    const query = selector.kind === 'production' ? `tag.production=${enc(selector.productionId)}` : `tag.${enc(selector.tag.slice(0, selector.tag.indexOf('=')))}=${enc(selector.tag.slice(selector.tag.indexOf('=') + 1))}`;
    const flows = await store.get<TamsFlow[]>(`/flows?${query}`);
    const memberIds = new Set(flows.flatMap((f) => (f.flow_collection ?? []).map((m) => m.id)));
    const cameraFlows = flows.filter((f) => (isMulti(f) || isVideo(f)) && !memberIds.has(f.id));
    // One camera per key: when a key has several flows (an old and a new recording), the one with the newest footage.
    const byKey = new Map<string, TamsFlow[]>();
    for (const f of cameraFlows) byKey.set(f.tags?.['angle'] || f.id, [...(byKey.get(f.tags?.['angle'] || f.id) ?? []), f]);
    for (const same of byKey.values()) {
      let pick = same[0]!;
      if (same.length > 1) {
        const ends = await Promise.all(same.map((f) => newestEnd(store, f.id).catch(() => null)));
        pick = same[ends.reduce<number>((best, e, i) => ((e ?? -1) > (ends[best] ?? -1) ? i : best), 0)]!;
      }
      found.push(cameraOf(pick, set.cameras));
    }
  }

  const allPads = found.length > 0 && found.every((c) => c.pad !== null);
  found.sort((a, b) => (allPads ? (a.pad ?? 0) - (b.pad ?? 0) : 0) || a.label.localeCompare(b.label) || a.flowId.localeCompare(b.flowId));
  if (found.length === 0) problems.push(selector.kind === 'production' ? 'No recording of this production was found in the store.' : selector.kind === 'tag' ? 'No stream in the store carries this tag.' : 'No stream was named.');
  if (found.length > MAX_CAMERAS) problems.push(`A replay has at most ${MAX_CAMERAS} cameras; this set has ${found.length}.`);
  return { cameras: found, problems };
}

interface Probe {
  width?: number;
  height?: number;
  hasVideo: boolean;
  end: number | null;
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
  return { hasVideo: true, width: video.essence_parameters?.frame_width, height: video.essence_parameters?.frame_height, end: await newestEnd(store, flowId) };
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
  return { ok: cameras.length > 0 && resolved.problems.length === 0 && cameras.every((c) => c.ok), cameras, problems: resolved.problems };
}

/** Resolve a set and check what it found. */
export async function checkSet(store: StoreReader, set: { selector: Selector; cameras: Record<string, CameraEdit> }, now = Date.now()) {
  const resolved = await resolveCameras(store, set);
  return { resolved, report: await checkCameras(store, resolved, now) };
}
