import type { DocumentScope } from 'nano';
import { isConflict, isNotFound } from '../db/index.js';
import { thumbName, type ThumbMarkers } from '../db/library-types.js';
import { listFlows, flowOf } from '../routes/playback.js';
import type { LibraryNotify } from './replay-state.js';
import type { StromClient } from './strom.js';

/**
 * Clip thumbnails (ADR-0024). One JPEG still per clip and camera, asked from Strom's still route at the clip's In and kept as an attachment on the
 * clip's document in CouchDB (`thumb-<streamId>`), with a marker `thumbs[streamId] = { inT, state }` saying which In and camera the image is for.
 *
 * A queue sends one request to Strom at a time. A job that cannot finish is never retried in a tight loop: it waits out a pause (by the answer) and
 * is tried again by the timer a limited number of times, and by the next call to `enqueue` (a clip made, a list opened) once the pause is over.
 */

export interface ThumbTiming {
  /** Pause after Strom said `busy`. */
  busyMs: number;
  /** Pause when there is no running flow to ask (`not_running`, flow not found, no flow for the group). */
  waitMs: number;
  /** Pause after a failure (502, 422, 400, a network error, an answer that is not understood). */
  pauseMs: number;
  /** The time one still request is given. */
  requestMs: number;
  /** How many times the timer alone retries a job after a failure; a later `enqueue` still can. */
  maxTimerRetries: number;
  /** The same for a job that waits for a running flow or for Strom to be free: it is cheap to look, so the limit is high (an hour at the default). */
  maxWaitRetries: number;
}

export const defaultThumbTiming: ThumbTiming = { busyMs: 2_000, waitMs: 15_000, pauseMs: 60_000, requestMs: 10_000, maxTimerRetries: 8, maxWaitRetries: 240 };

/** A camera's id in Strom's still route is a TAMS flow id: a UUID. Anything else cannot be asked for, and would only be refused. */
export const isStillSource = (streamId: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(streamId);

type Doc = Record<string, unknown> & { _id: string; _rev?: string };

interface Job {
  clipId: string;
  streamId: string;
  /** True for the clip's own camera: the job is dropped when the clip's camera is another by the time it stores. */
  own: boolean;
}

interface Waiting {
  inT: string;
  notBefore: number;
  timerRetries: number;
  /** How many timer retries this kind of wait gets. */
  limit: number;
}

/** What one still request came to. */
type Outcome = { kind: 'image'; bytes: Buffer } | { kind: 'nofootage' } | { kind: 'later'; ms: number; why: string };

/** The footage is not there: marked, and not asked again until the In or camera changes. */
const NO_FOOTAGE = new Set(['unknown_source', 'gap', 'out_of_range', 'gone']);
const NOT_RUNNING = new Set(['not_running', 'no_tams_source']);

export class Thumbnails {
  private readonly pending = new Map<string, Job>();
  private readonly waiting = new Map<string, Waiting>();
  private readonly deferred = new Map<string, Job>();
  private run: Promise<void> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  /** Strom requests that are in flight now: never more than one. */
  active = 0;

  constructor(
    private readonly docs: DocumentScope<Doc>,
    private readonly strom: StromClient | undefined,
    private readonly timing: ThumbTiming = defaultThumbTiming,
    private readonly warn: (msg: string) => void = () => undefined,
    private readonly changed: LibraryNotify = () => undefined,
  ) {}

  /** Whether this queue can do anything: without Strom there is nothing to ask. */
  get enabled(): boolean {
    return this.strom !== undefined;
  }

  /** Ask for the image of `streamId` on the clip. A no-op when there is no Strom or the id is not a TAMS flow id. */
  enqueue(clipId: string, streamId: string, own = true): void {
    if (!this.strom || this.stopped || !isStillSource(streamId)) return;
    const key = `${clipId}\n${streamId}`;
    this.deferred.delete(key);
    if (!this.pending.has(key)) this.pending.set(key, { clipId, streamId, own });
    this.start();
  }

  /** Resolves when the queue has nothing left to do now (jobs that wait for a pause are not counted). */
  async idle(): Promise<void> {
    while (this.run) await this.run;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.pending.clear();
    this.deferred.clear();
  }

  private start(): void {
    if (this.run) return;
    this.run = this.drain().finally(() => {
      this.run = null;
      if (this.pending.size > 0 && !this.stopped) this.start();
    });
  }

  private async drain(): Promise<void> {
    // The flow of a group is looked up once per pass: a pass that finds none waits, and the next pass looks again.
    const flows = new Map<string, string | null>();
    // Let the caller finish its answer first.
    await new Promise<void>((r) => setImmediate(r));
    while (!this.stopped) {
      const next = this.pending.entries().next();
      if (next.done) break;
      const [key, job] = next.value;
      this.pending.delete(key);
      try {
        await this.process(key, job, flows);
      } catch (err) {
        this.warn(`thumbnail for ${job.clipId} failed: ${err instanceof Error ? err.message : String(err)}`);
        this.defer(key, job, '', this.timing.pauseMs, false);
      }
    }
  }

  private defer(key: string, job: Job, inT: string, ms: number, waitsForFlow: boolean): void {
    const prev = this.waiting.get(key);
    this.waiting.set(key, {
      inT, notBefore: Date.now() + ms, timerRetries: (prev && prev.inT === inT ? prev.timerRetries : 0) + 1,
      limit: waitsForFlow ? this.timing.maxWaitRetries : this.timing.maxTimerRetries,
    });
    this.deferred.set(key, job);
    this.arm();
  }

  /** One timer, for the earliest job that is due and has timer retries left. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    let due = Infinity;
    for (const key of this.deferred.keys()) {
      const w = this.waiting.get(key);
      if (w && w.timerRetries <= w.limit) due = Math.min(due, w.notBefore);
    }
    if (due === Infinity || this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const now = Date.now();
      for (const [key, job] of [...this.deferred]) {
        const w = this.waiting.get(key);
        if (w && w.notBefore <= now && w.timerRetries <= w.limit) {
          this.deferred.delete(key);
          this.pending.set(key, job);
        }
      }
      this.arm();
      this.start();
    }, Math.max(10, due - Date.now()));
    this.timer.unref();
  }

  private async process(key: string, job: Job, flows: Map<string, string | null>): Promise<void> {
    const strom = this.strom!;
    const clip = await this.read(job.clipId);
    if (!clip) return; // deleted meanwhile
    const inT = String(clip['inT']);
    if (job.own && clip['streamId'] !== job.streamId) return; // the camera changed: a job for the new one is queued
    if (hasMarker(clip, job.streamId, inT)) {
      this.waiting.delete(key);
      return;
    }
    const wait = this.waiting.get(key);
    if (wait && wait.inT === inT && Date.now() < wait.notBefore) {
      // Still in its pause: left for the timer or the next `enqueue` after the pause.
      this.deferred.set(key, job);
      this.arm();
      return;
    }
    const groupId = String(clip['groupId']);
    let flowId = flows.get(groupId);
    if (flowId === undefined) {
      try {
        flowId = flowOf(await listFlows(strom), groupId)?.id ?? null;
      } catch {
        flowId = null;
      }
      flows.set(groupId, flowId);
    }
    if (!flowId) return this.defer(key, job, inT, this.timing.waitMs, true);

    const outcome = await this.ask(strom, flowId, job.streamId, inT);
    if (outcome.kind === 'later') {
      if (outcome.why === 'not_running') flows.delete(groupId);
      return this.defer(key, job, inT, outcome.ms, outcome.why === 'busy' || outcome.why === 'not_running');
    }
    const stored = await this.store(job, inT, outcome);
    if (stored) this.waiting.delete(key);
  }

  private async ask(strom: StromClient, flowId: string, streamId: string, inT: string): Promise<Outcome> {
    let res;
    this.active++;
    try {
      res = await strom.requestBytes(`/api/flows/${encodeURIComponent(flowId)}/replay-still/${encodeURIComponent(streamId)}?t=${inT}`, { timeoutMs: this.timing.requestMs });
    } catch (err) {
      return { kind: 'later', ms: this.timing.pauseMs, why: err instanceof Error ? err.message : 'network' };
    } finally {
      this.active--;
    }
    if (res.ok && /^image\/jpeg/i.test(res.contentType) && res.bytes.length > 0) return { kind: 'image', bytes: res.bytes };
    // Chosen by the answer's `error` code, not by the status: a 404 is "no footage" for four codes and a flow that is not there for another.
    let code = '';
    let message = '';
    try {
      const body = JSON.parse(res.bytes.toString('utf8')) as { error?: unknown; message?: unknown };
      if (typeof body.error === 'string') code = body.error;
      if (typeof body.message === 'string') message = body.message;
    } catch {
      // not JSON: handled by the status below
    }
    if (NO_FOOTAGE.has(code)) return { kind: 'nofootage' };
    if (code === 'busy' || res.status === 429) return { kind: 'later', ms: this.timing.busyMs, why: 'busy' };
    if (NOT_RUNNING.has(code) || /flow not found/i.test(code) || /flow not found/i.test(message)) return { kind: 'later', ms: this.timing.waitMs, why: 'not_running' };
    // 400 invalid, 422, 502 and anything not understood: later, with a pause.
    return { kind: 'later', ms: this.timing.pauseMs, why: code || `status ${res.status}` };
  }

  private async read(id: string): Promise<Doc | null> {
    try {
      const doc = await this.docs.get(id);
      return doc['type'] === 'clip' ? doc : null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  /**
   * Writes the marker (and the image) in one save of the clip's document. The document is read again for each try: another save (a rename, a tag, a
   * new In) changes its `_rev`, and the marker is checked against the current In and camera, so an image is never stored for an In that has moved on.
   * Answers false when it was not stored because the clip is gone or has moved on.
   */
  private async store(job: Job, inT: string, outcome: { kind: 'image'; bytes: Buffer } | { kind: 'nofootage' }): Promise<boolean> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const clip = await this.read(job.clipId);
      if (!clip || clip['inT'] !== inT || (job.own && clip['streamId'] !== job.streamId)) return false;
      const thumbs: ThumbMarkers = { ...((clip['thumbs'] as ThumbMarkers | undefined) ?? {}), [job.streamId]: { inT, state: outcome.kind === 'image' ? 'image' : 'nofootage' } };
      const attachments = { ...((clip['_attachments'] as Record<string, unknown> | undefined) ?? {}) };
      if (outcome.kind === 'image') attachments[thumbName(job.streamId)] = { content_type: 'image/jpeg', data: outcome.bytes.toString('base64') };
      else delete attachments[thumbName(job.streamId)];
      try {
        await this.docs.insert({ ...clip, thumbs, _attachments: attachments } as Doc);
        this.changed(String(clip['groupId']), ['clips']);
        return true;
      } catch (err) {
        if (!isConflict(err)) throw err;
      }
    }
    throw new Error('the clip kept changing, tried 5 times');
  }
}

/** Whether the clip already has a marker (image or no footage) for this camera and In. */
export function hasMarker(clip: Record<string, unknown>, streamId: string, inT: string): boolean {
  const m = (clip['thumbs'] as ThumbMarkers | undefined)?.[streamId];
  return m !== undefined && m.inT === inT;
}

/**
 * The clip's thumbnail markers and attachments after a change of its In or camera: what was made for the old In, or for the camera the clip left,
 * is dropped (omitting an attachment from the saved document removes it). Returns the document itself when nothing changes.
 */
export function pruneThumbs<T extends Record<string, unknown>>(before: Record<string, unknown>, after: T): T {
  const thumbs = after['thumbs'] as ThumbMarkers | undefined;
  if (!thumbs) return after;
  const left = before['streamId'] !== after['streamId'] ? String(before['streamId']) : null;
  const keep: ThumbMarkers = {};
  const attachments = { ...((after['_attachments'] as Record<string, unknown> | undefined) ?? {}) };
  let changed = false;
  for (const [streamId, m] of Object.entries(thumbs)) {
    if (m.inT === after['inT'] && streamId !== left) keep[streamId] = m;
    else {
      changed = true;
      delete attachments[thumbName(streamId)];
    }
  }
  if (!changed) return after;
  const { thumbs: _t, _attachments: _a, ...rest } = after;
  return { ...rest, ...(Object.keys(keep).length ? { thumbs: keep } : {}), ...(Object.keys(attachments).length ? { _attachments: attachments } : {}) } as unknown as T;
}
