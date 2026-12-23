import { randomUUID } from 'node:crypto';
import type { DocumentScope } from 'nano';
import { readSelector } from '../db/replay-set-types.js';
import { nextClipNumber } from './clip-number.js';
import { IMPORTED_TAG_FILTER, deleteStreamIfUnused } from './imported.js';
import type { LocalUploads } from './local-upload.js';
import { exportVideoEncProperties } from './playlist-export.js';
import type { EncoderPreference } from './replay-flow.js';
import { TAI_AHEAD_OF_UTC_NS } from './range-check.js';
import { checkCameras, resolveCameras } from './replay-set.js';
import type { LibraryNotify } from './replay-state.js';
import { presignGetUrl, type S3Target } from './s3.js';
import { mediaPlayerHasEosAtEnd, tamsOutputHasOffline, type StromClient } from './strom.js';
import type { StromEvents } from './strom-events.js';
import { streamExtentNs } from './streams.js';
import type { TamsClient } from './tams.js';

/**
 * Importing a file from an S3 connection as a clip (#238, part of #234). A job per file, into a group:
 *
 * 1. Strom downloads the object from a short-lived signed URL into its media folder (`POST /api/media/download`, polled through
 *    `GET /api/media/downloads`).
 * 2. A flow of its own plays the file once, as fast as Strom can (#303): a media player with `sync` off, `builtin.videoformat` to the size of
 *    the group's first camera, the export's H.264 encoder (and AAC for the sound) and Strom's TAMS Output in offline mode into the group's
 *    store, tagged as imported (`imported.ts`). The frame rate is the file's own.
 * 3. When the TAMS Output reports the write complete (`TamsWriteFinished`; an end of stream alone is not enough), one clip covers the written stream, from its first segment to its last (`imported: true` on the clip).
 *
 * A file from the operator's own disk (#240) takes the place of step 1's S3 URL: the Studio has uploaded it to Open Replay (`local-upload.ts`),
 * and Strom downloads it from a one-time address of Open Replay with a service token in the `Authorization` header. Open Replay's copy is deleted
 * when the job ends, done or failed. Strom's `done` is not trusted alone: a sign-in page that a proxy answered with 200 also ends `done`, so the job
 * fails unless the one-time address was served and the byte count is the assembled size.
 *
 * A failed or cancelled job makes no clip and deletes the partial stream through the imported-stream delete. The downloaded file is deleted
 * from Strom's media folder whatever the outcome. Owner's decision on #234 amends ADR-0020 for streams Open Replay imports.
 */

/** Where in Strom's media folder an import is downloaded: one folder per job. */
export const IMPORT_DIR = 'open-replay-imports';

/** The most import jobs tracked at once (waiting, running, finished and failed), so the list stays bounded. */
export const MAX_IMPORT_JOBS = 20;

/** The flow tag that names the job that wrote a stream, so a half-written stream can be found and deleted. Dot-free like the marker. */
export const IMPORT_JOB_TAG = 'openreplay_import_job';

/**
 * How far before the clock the stored times of an import start. Left to itself an offline write starts at the clock and ends ahead of it,
 * and Strom's replay player takes a flow that ends ahead of the clock for a live one with a negative lag, which it shares with every player
 * on the same store (Strom `replay/timeline/edge.rs`, `observe_lag`: only a lag over 30 s is left out). The length of the file is not
 * known before the flow runs, so the start is a day back; a file that would still end ahead of the clock is refused.
 */
export const IMPORT_START_BEFORE_MS = 24 * 60 * 60_000;

/** The clock as Strom writes it: TAI, in ns. */
const taiNowNs = () => BigInt(Date.now()) * 1_000_000n + TAI_AHEAD_OF_UTC_NS;

/** How long the signed URL handed to Strom lives, in seconds. Strom reads it once, when the download starts. */
export const IMPORT_URL_SECONDS = 900;

/** The `connectionId` of a job whose file came from the operator's own disk. */
export const LOCAL_CONNECTION = 'local';

export type ImportState = 'waiting' | 'downloading' | 'importing' | 'finished' | 'failed';

export interface ImportJob {
  jobId: string;
  groupId: string;
  /** The storage connection the file is read from, and its name. */
  connectionId: string;
  connectionName?: string;
  /** The object key, and the file name (its last part) the clip is named after. */
  key: string;
  fileName: string;
  state: ImportState;
  /** 0 to 1: the download is the first half (bytes received over the size), the import is the second half and reports 0.5 until it is done. */
  progress: number;
  /** Bytes Strom has downloaded, and the size when the store announced it. */
  bytes?: number;
  totalBytes?: number;
  error?: string;
  /** The imported stream and the clip made, once the job has finished. */
  streamId?: string;
  clipId?: string;
}

/** What a job needs of the storage connections: the connection as a read target. */
export interface ImportStorage {
  resolve(id: string): Promise<{ name: string; target: S3Target; prefix: string } | { error: string }>;
}

export interface ImportTiming {
  /** Between two reads of the download's progress, in ms. */
  pollMs: number;
  /** A download whose byte count has not moved for this long is failed, in ms. */
  stallMs: number;
  /** The longest the import may take after the download, in ms. */
  runMs: number;
}
export const IMPORT_TIMING: ImportTiming = { pollMs: 500, stallMs: 5 * 60_000, runMs: 2 * 60 * 60_000 };

export interface ImportsOptions {
  /** Strom's event stream: the import ends on its `TamsWriteFinished` and fails on its `PipelineError`. */
  events: Pick<StromEvents, 'subscribe'>;
  storage: ImportStorage;
  /** The group's store (`Connections.clientForGroup`). */
  tamsFor(groupId: string): Promise<TamsClient | undefined>;
  /** The library's documents: the group's replay set (its first camera) and the clip. */
  docs: DocumentScope<Record<string, unknown>>;
  /** Told when the clip has been saved. */
  libraryChanged?: LibraryNotify;
  encoderPreference?: EncoderPreference;
  oscAccessToken?: string;
  /** Import from local disk (#240): where uploads are kept, Open Replay's public address (read when a job starts) and the service token for Strom's header. */
  uploads?: LocalUploads;
  publicUrl?: () => string | undefined;
  /** A short-lived service token for Open Replay's own service, or undefined where there is no platform proxy (no `OSC_ACCESS_TOKEN`). */
  serviceToken?: () => Promise<string | undefined>;
  timing?: Partial<ImportTiming>;
  warn?: (message: string) => void;
}

/** A refusal to start: the route answers it with `status`. */
export class ImportRefused extends Error {
  constructor(readonly status: 404 | 409 | 422, message: string) {
    super(message);
  }
}

class Cancelled extends Error {
  constructor() {
    super('The import was cancelled.');
  }
}

interface Internal {
  job: ImportJob;
  tams?: TamsClient;
  flowId?: string;
  downloadId?: string;
  unsubscribe?: () => void;
  /** Settles the wait for the flow to end. */
  end?: { resolve: () => void; reject: (err: Error) => void };
  cancelled?: boolean;
  /** The URL handed to Strom, to be kept out of any message. */
  url?: string;
  /** A local-disk job: the upload it reads, and the one-time token of its address. */
  uploadId?: string;
  /** The size of the assembled upload in bytes. */
  uploadSize?: number;
  token?: string;
  run?: Promise<void>;
}

const requestMs = 10_000;

/** The size of a camera as Strom's `builtin.videoformat` takes it. */
export interface Size {
  width: number;
  height: number;
}

/** The size of the group's first camera (camera order as `resolveCameras` gives it), or why it cannot be read. */
export async function firstCameraSize(docs: DocumentScope<Record<string, unknown>>, tams: TamsClient, groupId: string): Promise<Size | { error: string }> {
  let set: Record<string, any>;
  try {
    set = await docs.get(groupId);
  } catch {
    return { error: 'The replay of this group no longer exists.' };
  }
  if (set['type'] !== 'replay-set') return { error: 'The group is not a replay.' };
  const resolved = await resolveCameras(tams, { selector: readSelector(set['selector']), cameras: set['cameras'] ?? {} });
  const first = resolved.cameras[0];
  if (!first) return { error: `The replay has no camera to take the picture size from. ${resolved.problems.join(' ')}`.trim() };
  const report = (await checkCameras(tams, { cameras: [first], problems: [] })).cameras[0];
  if (!report?.width || !report.height) return { error: `The size of the first camera (${first.label}) cannot be read from the store.` };
  return { width: report.width, height: report.height };
}

/** The Strom flow of one import. Exported for the tests. */
export function buildImportFlow(o: { jobId: string; fileName: string; file: string; size: Size; tams: Pick<TamsClient, 'url' | 'authMode' | 'serviceId' | 'isOsc'>; encoderPreference?: EncoderPreference }) {
  const { jobId, size, tams } = o;
  const start = taiNowNs() - BigInt(IMPORT_START_BEFORE_MS) * 1_000_000n;
  return {
    id: randomUUID(),
    name: `Open Replay import: ${o.fileName}`.slice(0, 100),
    properties: { description: `Open Replay import ${jobId}`, ephemeral: false },
    elements: [],
    blocks: [
      // The file plays once, not paced by the clock, at its own frame rate (no `output_framerate`, no `videorate`).
      { id: 'imp_in', block_definition_id: 'builtin.media_player', name: 'Import player', properties: { mode: 'playlist', playlist: JSON.stringify([o.file]), loop_playlist: false, eos_at_end: true, sync: false, num_video_tracks: 1, num_audio_tracks: 1 }, position: { x: 100, y: 100 } },
      { id: 'imp_fmt', block_definition_id: 'builtin.videoformat', name: 'Size of the group', properties: { resolution: `${size.width}x${size.height}` }, position: { x: 300, y: 100 } },
      { id: 'imp_enc', block_definition_id: 'builtin.videoenc', name: 'Enc import', properties: exportVideoEncProperties(o.encoderPreference), position: { x: 500, y: 100 } },
      { id: 'imp_aenc', block_definition_id: 'builtin.audioenc', name: 'Audio enc import', properties: { codec: 'aac' }, position: { x: 500, y: 220 } },
      // No `retention_s`: the stream stays until Open Replay deletes it with its last clip.
      {
        id: 'imp_out', block_definition_id: 'builtin.tams_output', name: 'Store',
        properties: {
          gateway_url: tams.url, auth_mode: tams.authMode, ...(tams.isOsc ? { osc_service_id: tams.serviceId } : {}), container: 'mpegts',
          label: `Import: ${o.fileName}`.slice(0, 200), tags: `${IMPORTED_TAG_FILTER}, ${IMPORT_JOB_TAG}=${jobId}`, num_video_tracks: 1, num_audio_tracks: 1,
          offline: true, offline_start_tai: `${start / 1_000_000_000n}:${start % 1_000_000_000n}`,
        },
        position: { x: 750, y: 160 },
      },
    ],
    links: [
      { from: 'imp_in:video_out', to: 'imp_fmt:video_in' },
      { from: 'imp_fmt:video_out', to: 'imp_enc:video_in' },
      { from: 'imp_enc:encoded_out', to: 'imp_out:video_in_0' },
      { from: 'imp_in:audio_out', to: 'imp_aenc:audio_in' },
      { from: 'imp_aenc:encoded_out', to: 'imp_out:audio_in_0' },
    ],
  };
}

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const detailOf = (body: Record<string, unknown>) => String(body['details'] ?? body['error'] ?? body['raw'] ?? '').slice(0, 300);
interface MediaEntry { name: string; is_directory: boolean }
const entriesOf = (body: Record<string, unknown>): MediaEntry[] => (Array.isArray(body['entries']) ? (body['entries'] as MediaEntry[]) : []).filter((x) => typeof x?.name === 'string');
const isPlainName = (n: string) => n !== '' && n !== '.' && n !== '..' && !/[\\/]/.test(n);

interface StoreFlow { id: string; format?: string; flow_collection?: { id: string }[] }

/** The import jobs of this process, in the order they came in: at most one runs at a time (it is one Strom flow), the others wait. */
export class MediaImports {
  private readonly jobs = new Map<string, Internal>();
  private readonly timing: ImportTiming;

  constructor(private readonly strom: StromClient, private readonly opts: ImportsOptions) {
    this.timing = { ...IMPORT_TIMING, ...opts.timing };
  }

  get(jobId: string): ImportJob | undefined {
    return this.jobs.has(jobId) ? { ...this.jobs.get(jobId)!.job } : undefined;
  }

  /** The jobs in the order they came in, optionally only those of one group. */
  list(groupId?: string): ImportJob[] {
    return [...this.jobs.values()].map((e) => ({ ...e.job })).filter((j) => groupId === undefined || j.groupId === groupId);
  }

  private active(): Internal | undefined {
    return [...this.jobs.values()].find((e) => e.job.state === 'downloading' || e.job.state === 'importing' || e.run !== undefined);
  }

  /** Checks the limit and queues the job. Returns at once; the file is downloaded and imported in the background. */
  start(req: { groupId: string; connectionId: string; key: string }): ImportJob {
    if (this.jobs.size >= MAX_IMPORT_JOBS) throw new ImportRefused(409, `There are already ${MAX_IMPORT_JOBS} imports in the list. Remove finished ones, then import again.`);
    const jobId = randomUUID().slice(0, 8);
    const fileName = req.key.split('/').filter(Boolean).pop() ?? req.key;
    const e: Internal = { job: { jobId, groupId: req.groupId, connectionId: req.connectionId, key: req.key, fileName, state: 'waiting', progress: 0 } };
    this.jobs.set(jobId, e);
    this.pump();
    return { ...e.job };
  }

  /** Strom's largest download in bytes, or undefined when Strom does not say (older versions) or cannot be asked. Part of the Strom shape of #240. */
  async downloadLimit(): Promise<number | undefined> {
    try {
      const res = await this.strom.request('/api/media/downloads', { timeoutMs: requestMs });
      const n = Number(res.body['download_max_bytes']);
      return res.ok && Number.isFinite(n) && n > 0 ? n : undefined;
    } catch {
      return undefined;
    }
  }

  /** Queues the import of a finished upload (#240). The job takes the upload: it is deleted when the job ends. */
  async startLocal(req: { groupId: string; uploadId: string }): Promise<ImportJob> {
    const uploads = this.opts.uploads;
    if (!uploads) throw new ImportRefused(422, 'Import from local disk is not available.');
    if (this.jobs.size >= MAX_IMPORT_JOBS) throw new ImportRefused(409, `There are already ${MAX_IMPORT_JOBS} imports in the list. Remove finished ones, then import again.`);
    const up = await uploads.get(req.uploadId);
    if (!up) throw new ImportRefused(404, 'No such upload. It may have been removed after a day; upload the file again.');
    if (!up.complete) throw new ImportRefused(409, `The upload is not finished: ${up.parts} of ${up.totalParts} parts have arrived.`);
    if ([...this.jobs.values()].some((j) => j.uploadId === up.uploadId)) throw new ImportRefused(409, 'This upload is already being imported.');
    uploads.claim(up.uploadId);
    const jobId = randomUUID().slice(0, 8);
    const e: Internal = { uploadId: up.uploadId, uploadSize: up.size, job: { jobId, groupId: req.groupId, connectionId: LOCAL_CONNECTION, connectionName: 'This computer', key: up.fileName, fileName: up.fileName, state: 'waiting', progress: 0, totalBytes: up.size } };
    this.jobs.set(jobId, e);
    this.pump();
    return { ...e.job };
  }

  private pump(): void {
    if (this.active()) return;
    const e = [...this.jobs.values()].find((j) => j.job.state === 'waiting');
    if (!e) return;
    e.job.state = 'downloading';
    e.run = this.execute(e).finally(() => {
      e.run = undefined;
      this.pump();
    });
  }

  /**
   * Cancels a waiting or running job: it ends `failed` ("The import was cancelled."), makes no clip, and its stream and file go. Returns false
   * when there is no such job or it has ended already.
   */
  async cancel(jobId: string): Promise<boolean> {
    const e = this.jobs.get(jobId);
    if (!e || e.cancelled || e.job.state === 'finished' || e.job.state === 'failed') return false;
    e.cancelled = true;
    if (e.job.state === 'waiting') {
      e.job.state = 'failed';
      e.job.error = new Cancelled().message;
      if (e.uploadId) await this.opts.uploads?.remove(e.uploadId);
      return true;
    }
    // While the download request is still in flight there is no id yet: `work` cancels the download when Strom answers.
    await this.cancelDownload(e);
    e.end?.reject(new Cancelled());
    await e.run;
    return true;
  }

  /** Asks Strom to stop the job's download, once Strom has given it an id. Never throws. */
  private async cancelDownload(e: Internal): Promise<void> {
    if (!e.downloadId) return;
    await this.strom.request(`/api/media/downloads/${encodeURIComponent(e.downloadId)}`, { method: 'DELETE', timeoutMs: requestMs }).catch(() => undefined);
  }

  /** Drops a finished or failed job from the list. False when there is none; throws a refusal for a job that is still active. */
  remove(jobId: string): boolean {
    const e = this.jobs.get(jobId);
    if (!e) return false;
    if (e.job.state !== 'finished' && e.job.state !== 'failed') throw new ImportRefused(409, 'The import is still running. Cancel it first.');
    this.jobs.delete(jobId);
    return true;
  }

  private warn(message: string): void {
    try { this.opts.warn?.(message); } catch { /* logging must not fail a cleanup */ }
  }

  /** Scrubs the signed URL, and anything shaped like its query, from a message. */
  private scrub(e: Internal, message: string): string {
    let cleaned = e.url ? message.split(e.url).join('[signed URL]') : message;
    if (e.token) cleaned = cleaned.split(e.token).join('[token]');
    return cleaned.replace(/X-Amz-[A-Za-z-]+=[^&\s"')]*/g, 'X-Amz-...');
  }

  private async execute(e: Internal): Promise<void> {
    let failure: unknown;
    try {
      await this.work(e);
    } catch (err) {
      failure = e.cancelled ? new Cancelled() : err;
    }
    e.unsubscribe?.();
    await this.teardown(e);
    await this.deleteDir(e);
    // Open Replay's own copy of a local file goes with the job, whatever the outcome.
    if (e.uploadId) await this.opts.uploads?.remove(e.uploadId);
    if (failure !== undefined) {
      await this.deletePartial(e);
      e.job.error = this.scrub(e, messageOf(failure));
      e.job.state = 'failed';
      delete e.job.clipId;
      delete e.job.streamId;
    } else {
      e.job.progress = 1;
      e.job.state = 'finished';
    }
  }

  private async work(e: Internal): Promise<void> {
    const { strom } = this;
    const { job } = e;
    const dest = e.uploadId ? undefined : await this.opts.storage.resolve(job.connectionId);
    if (dest) {
      if ('error' in dest) throw new Error(dest.error);
      job.connectionName = dest.name;
      if (!job.key.startsWith(dest.prefix)) throw new Error(`The file is not under the connection's folder (${dest.prefix || '/'}).`);
    }
    const tams = await this.opts.tamsFor(job.groupId);
    if (!tams) throw new Error('The store of this group is not available. Set TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC).');
    e.tams = tams;
    const size = await firstCameraSize(this.opts.docs, tams, job.groupId);
    if ('error' in size) throw new Error(size.error);
    if (e.cancelled) throw new Cancelled();

    // Checked before anything is downloaded: without the property the flow never ends (#273).
    if (!(await mediaPlayerHasEosAtEnd(strom, requestMs))) {
      throw new Error('This Strom cannot import a file yet: its media player has no eos_at_end property. Update Strom. Nothing was downloaded.');
    }
    if (!(await tamsOutputHasOffline(strom, requestMs))) {
      throw new Error('This Strom cannot import a file yet: its TAMS Output has no offline property. Update Strom. Nothing was downloaded.');
    }

    // 1. Strom downloads the file from a short-lived signed URL.
    const dir = `${IMPORT_DIR}/${job.jobId}`;
    // Strom makes one level at a time: a folder whose parent is missing is refused with 400.
    await this.ensureDir(IMPORT_DIR);
    await this.ensureDir(dir);
    const ext = /\.[A-Za-z0-9]{1,8}$/.exec(job.key)?.[0]?.toLowerCase() ?? '';
    const filename = `source${ext}`;
    const source: { url: string; bearer?: string | undefined } = dest ? { url: presignGetUrl(dest.target, job.key, { expiresSec: IMPORT_URL_SECONDS }) } : await this.localSource(e);
    e.url = source.url;
    // The one place that knows the shape of Strom's download request (`headers`: Strom PR #1621): a list of `{ name, value }`.
    const started = await strom.request('/api/media/download', {
      method: 'POST', timeoutMs: requestMs,
      json: { url: source.url, path: dir, filename, overwrite: false, ...(source.bearer ? { headers: [{ name: 'Authorization', value: `Bearer ${source.bearer}` }] } : {}) },
    });
    if (!started.ok) throw new Error(`Strom would not download the file (${started.status}): ${detailOf(started.body)}`);
    e.downloadId = String(started.body['job_id'] ?? '');
    // A cancel during the request found no id to cancel, so the download Strom has just started is stopped here.
    if (e.cancelled) {
      await this.cancelDownload(e);
      throw new Cancelled();
    }
    const done = await this.awaitDownload(e);
    if (e.uploadId) this.checkLocalDownload(e, done);

    // 2. The file plays once into the group's store.
    job.state = 'importing';
    job.progress = 0.5;
    const flow = buildImportFlow({ jobId: job.jobId, fileName: job.fileName, file: `${dir}/${filename}`, size, tams, encoderPreference: this.opts.encoderPreference });
    const ended = new Promise<void>((resolve, reject) => { e.end = { resolve, reject }; });
    ended.catch(() => undefined);
    // Listen before the flow exists, so the connection is up long before the write ends.
    e.unsubscribe = this.opts.events.subscribe((ev) => {
      if (ev.data?.['flow_id'] !== e.flowId || e.flowId === undefined) return;
      if (ev.type === 'TamsWriteFinished' && ev.data?.['block_id'] === 'imp_out') {
        // Only `complete` says the whole file is in the store: an end of stream can come with segments still to upload.
        if (ev.data['result'] === 'complete') e.end?.resolve();
        else e.end?.reject(new Error(`Strom could not write the file to the store: ${String(ev.data['reason'] ?? 'Strom gave no reason')}`));
      } else if (ev.type === 'PipelineError') e.end?.reject(new Error(`Strom could not import the file: ${String(ev.data?.['error'] ?? 'unknown error')}`));
    });
    const created = await strom.request('/api/flows', { method: 'POST', json: flow, timeoutMs: requestMs });
    const flowId = ((created.body['flow'] as { id?: string } | undefined)?.id ?? created.body['id']) as string | undefined;
    if (!flowId) throw new Error(`Strom would not create the import flow: ${detailOf(created.body)}`);
    e.flowId = flowId;
    if (e.cancelled) throw new Cancelled();
    if (tams.isOsc) await strom.request(`/api/osc/pat/${flowId}`, { method: 'PUT', json: { pat: this.opts.oscAccessToken }, timeoutMs: requestMs });
    const run = await strom.request(`/api/flows/${flowId}/start`, { method: 'POST', timeoutMs: requestMs });
    if (!run.ok) throw new Error(`Strom could not start the import of this file (${run.status}): ${detailOf(run.body) || 'is it a video file?'}`);
    const guard = setTimeout(() => e.end?.reject(new Error('The import did not finish in time.')), this.timing.runMs);
    try {
      await ended;
    } finally {
      clearTimeout(guard);
    }
    if (e.cancelled) throw new Cancelled();
    // The write is complete; the flow is done with.
    await strom.request(`/api/flows/${flowId}/stop`, { method: 'POST', timeoutMs: requestMs });

    // 3. One clip covers the stream.
    const streamId = await this.findStream(e, tams);
    const extent = await streamExtentNs(tams, streamId);
    if (!extent || extent.end <= extent.start) throw new Error('The file gave no video to import. Is it a video file Strom can read?');
    if (extent.end > taiNowNs()) throw new Error(`The file is too long to import: it has to be shorter than ${IMPORT_START_BEFORE_MS / 3_600_000} hours.`);
    if (e.cancelled) throw new Cancelled();
    job.streamId = streamId;
    job.clipId = await this.makeClip(job, streamId, extent);
  }

  /** Makes a folder in Strom's media folder, whose parent must exist. A folder that is already there (409) is fine. */
  private async ensureDir(path: string): Promise<void> {
    const made = await this.strom.request('/api/media/directory', { method: 'POST', json: { path }, timeoutMs: requestMs });
    if (!made.ok && made.status !== 409) throw new Error(`Strom would not make a folder for the file (${made.status}).`);
  }

  /**
   * The one-time address of a local file, and the service token Strom sends with it. The token is minted just before the download request, so
   * it has the whole of its life when Strom uses it.
   */
  private async localSource(e: Internal): Promise<{ url: string; bearer: string | undefined }> {
    const base = this.opts.publicUrl?.();
    if (!base) throw new Error('Import from local disk needs PUBLIC_URL (Open Replay\'s public address) to be set.');
    e.token = this.opts.uploads!.oneTimeToken(e.uploadId!);
    let bearer: string | undefined;
    try {
      bearer = await this.opts.serviceToken?.();
    } catch (err) {
      throw new Error(`Open Replay could not get a service token for Strom's download: ${messageOf(err)}`);
    }
    return { url: `${base}/api/v1/local-files/${e.token}`, bearer };
  }

  /**
   * A platform proxy answers a request without a valid token with a redirect to its sign-in page, which Strom follows and saves as the file
   * (a `done` download of a small HTML page). So `done` is only believed when Open Replay served the file and the size is the assembled one.
   */
  private checkLocalDownload(e: Internal, d: { bytes: number }): void {
    if (!this.opts.uploads!.wasServed(e.token!)) {
      throw new Error('Strom did not fetch the file from Open Replay: the download address was refused or had expired (a sign-in page may have been saved instead). Try again.');
    }
    if (d.bytes !== e.uploadSize) {
      throw new Error(`Strom downloaded ${d.bytes} bytes but the uploaded file is ${e.uploadSize} bytes. Try again.`);
    }
  }

  /** Waits for Strom's download of the file, and fails with Strom's own reason. */
  private async awaitDownload(e: Internal): Promise<{ bytes: number }> {
    const { job } = e;
    let last = -1;
    let movedAt = Date.now();
    for (;;) {
      if (e.cancelled) throw new Cancelled();
      const res = await this.strom.request('/api/media/downloads', { timeoutMs: requestMs });
      if (!res.ok) throw new Error(`Strom would not report the download (${res.status}).`);
      const list = Array.isArray(res.body['downloads']) ? (res.body['downloads'] as { job_id: string; bytes: number; total?: number; state: string; error?: string }[]) : [];
      const d = list.find((x) => x.job_id === e.downloadId);
      if (!d) throw new Error('Strom lost the download of the file.');
      job.bytes = d.bytes;
      if (d.total !== undefined) job.totalBytes = d.total;
      if (d.total) job.progress = Math.min(0.5, 0.5 * (d.bytes / d.total));
      if (d.state === 'done') return d;
      if (d.state === 'failed') throw new Error(`The download failed: ${d.error ?? 'Strom gave no reason'}`);
      if (d.state === 'cancelled') throw e.cancelled ? new Cancelled() : new Error('Strom cancelled the download.');
      if (d.bytes !== last) {
        last = d.bytes;
        movedAt = Date.now();
      } else if (Date.now() - movedAt > this.timing.stallMs) {
        throw new Error('The download stopped: no bytes arrived for too long.');
      }
      await sleep(this.timing.pollMs);
    }
  }

  /** The flows this job wrote, outermost first: a multi flow when there is one, else the first flow no other lists as its member. */
  private async jobFlows(tams: TamsClient, jobId: string): Promise<StoreFlow[]> {
    const flows = await tams.get<StoreFlow[]>(`/flows?tag.${IMPORT_JOB_TAG}=${encodeURIComponent(jobId)}`);
    const members = new Set(flows.flatMap((f) => (f.flow_collection ?? []).map((m) => m.id)));
    return flows.filter((f) => !members.has(f.id)).sort((a, b) => Number(b.format?.endsWith(':multi') ?? false) - Number(a.format?.endsWith(':multi') ?? false));
  }

  private async findStream(e: Internal, tams: TamsClient): Promise<string> {
    const top = (await this.jobFlows(tams, e.job.jobId))[0];
    if (!top) throw new Error('The store has no stream from this import. Strom wrote nothing.');
    return top.id;
  }

  private async makeClip(job: ImportJob, streamId: string, extent: { start: bigint; end: bigint }): Promise<string> {
    const docs = this.opts.docs;
    const now = new Date().toISOString();
    const id = `clip:${randomUUID()}`;
    const number = await nextClipNumber(docs, job.groupId);
    await docs.insert({
      _id: id, type: 'clip', groupId: job.groupId, name: job.fileName.slice(0, 200), streamId,
      inT: extent.start.toString(), outT: extent.end.toString(), tags: [], speed: 1, audio: true, imported: true, number, createdAt: now, updatedAt: now,
    } as never);
    this.opts.libraryChanged?.(job.groupId, ['clips']);
    return id;
  }

  /** What a failed or cancelled job wrote to the store goes through the imported-stream delete: a flow without the marker is never deleted. Never throws. */
  private async deletePartial(e: Internal): Promise<void> {
    try {
      const tams = e.tams ?? (await this.opts.tamsFor(e.job.groupId));
      if (!tams) return;
      for (const f of await this.jobFlows(tams, e.job.jobId)) await deleteStreamIfUnused(tams, this.opts.docs, f.id);
    } catch (err) {
      this.warn(`Import cleanup: the partial stream of ${e.job.jobId} could not be deleted: ${messageOf(err)}`);
    }
  }

  /** The flow of a job ends with it, whatever the outcome. Never throws. */
  private async teardown(e: Internal): Promise<void> {
    const id = e.flowId;
    if (!id) return;
    e.flowId = undefined;
    await this.strom.request(`/api/flows/${id}/stop`, { method: 'POST', timeoutMs: requestMs }).catch(() => undefined);
    await this.strom.request(`/api/flows/${id}`, { method: 'DELETE', timeoutMs: requestMs }).catch(() => undefined);
  }

  /** Deletes one path in Strom's media folder. Returns whether it is gone (a 404 counts as gone). Never throws. */
  private async deleteMedia(kind: 'file' | 'directory', path: string): Promise<boolean> {
    try {
      const res = await this.strom.request(`/api/media/${kind}/${encodePath(path)}`, { method: 'DELETE', timeoutMs: requestMs });
      if (res.ok || res.status === 404) return true;
      this.warn(`Import cleanup: Strom answered ${res.status} deleting the ${kind} ${path}.`);
    } catch (err) {
      this.warn(`Import cleanup: deleting the ${kind} ${path} failed: ${messageOf(err)}`);
    }
    return false;
  }

  /** Deletes a folder of the import area with the files in it. Never throws. */
  private async deleteDirAt(dir: string): Promise<void> {
    try {
      const listed = await this.strom.request(`/api/media?path=${encodeURIComponent(dir)}`, { timeoutMs: requestMs });
      if (listed.status === 404) return;
      if (!listed.ok) return this.warn(`Import cleanup: Strom answered ${listed.status} listing ${dir}.`);
      let all = true;
      for (const f of entriesOf(listed.body).filter((x) => !x.is_directory && isPlainName(x.name))) {
        if (!(await this.deleteMedia('file', `${dir}/${f.name}`))) all = false;
      }
      if (all) await this.deleteMedia('directory', dir);
    } catch (err) {
      this.warn(`Import cleanup failed: ${messageOf(err)}`);
    }
  }

  private async deleteDir(e: Internal): Promise<void> {
    await this.deleteDirAt(`${IMPORT_DIR}/${e.job.jobId}`);
  }

  /**
   * Empties the import folder: the folder of every job the API no longer tracks (a restart leaves no job behind). Touches nothing outside
   * `open-replay-imports`. Logs failures, never throws.
   */
  async cleanAll(): Promise<void> {
    try {
      const listed = await this.strom.request(`/api/media?path=${encodeURIComponent(IMPORT_DIR)}`, { timeoutMs: requestMs });
      if (listed.status === 404 || !listed.ok) return;
      const busy = new Set(this.jobs.keys());
      for (const d of entriesOf(listed.body).filter((x) => x.is_directory && isPlainName(x.name) && !busy.has(x.name))) await this.deleteDirAt(`${IMPORT_DIR}/${d.name}`);
    } catch (err) {
      this.warn(`Import cleanup failed: ${messageOf(err)}`);
    }
  }
}
