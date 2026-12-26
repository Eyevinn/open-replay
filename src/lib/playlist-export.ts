import { randomUUID } from 'node:crypto';
import { PlaylistRunner, type EndAction, type RunnerItem, type VideoFade } from './playlist-runner.js';
import { exportRefusalMessage, findGapNs, findRangeRefusal, utcClock } from './range-check.js';
import { NO_AUDIO_FEATURES, StromReplayLink, readPlayerFeatures, stromAudioFields, stromVideoFields, type AudioFeatures } from './replay-link.js';
import type { EncoderPreference } from './replay-flow.js';
import { S3_PART_SIZE, describeS3Failure, putObjectMultipart, type S3Target } from './s3.js';
import { videoParameters, type Flow, type Rational, type VideoParameters } from './streams.js';
import type { TamsClient } from './tams.js';
import { StromClient, mediaPlayerHasClips, recorderHasCompactMp4 } from './strom.js';
import type { StromEvents } from './strom-events.js';
import { START_TIMING, waitPlaying, type Timing } from './take.js';

/**
 * Exporting a playlist as an MP4 (#141). A job plays the playlist in a Strom flow of its own (never the operator's replay flow), in real time:
 * a clip player, an H.264 encoder and an AAC encoder, and Strom's Recorder block writing one MP4. The playlist is played by the same runner as
 * a normal playback, so entry order, In/Out, speed, skipped entries and each entry's Audio setting (ADR-0005, ADR-0018) mean the same here.
 * A playlist's audio and video transitions and fades are in the file also when the playlist has auto-play off, as the entries play back to back.
 * When the run is over the flow is taken down and the file is left in Strom's media folder, to be streamed to the browser.
 * The job makes the file first and hands it over after: to the browser (local disk, the default) or, with a storage connection (#232),
 * streamed from Strom into an S3 bucket, after which the file is deleted from Strom.
 */

/** The longest playlist a v1 export takes, in playing time (each entry at its own speed). */
export const MAX_EXPORT_MS = 10 * 60 * 1000;

/** Where in Strom's media folder an export is written: one folder per job. */
export const EXPORT_DIR = 'open-replay-exports';

/** How long a finished export's file is kept when it is not downloaded, in ms (ADR-0023). A completed download deletes it at once. */
export const EXPORT_KEEP_MS = 15 * 60 * 1000;

/** The most jobs the API tracks at once (waiting, running, finished and failed), so the queue stays bounded. */
export const MAX_EXPORT_JOBS = 20;

/** What a job reports once its file is gone (downloaded or past its time). */
export const EXPORT_EXPIRED = 'That export has expired. Export again.';

/** The destination of an export that stays on the API host's disk and goes to the browser. */
export const LOCAL_DESTINATION = 'local';

/** `uploading`: the file is made and is being written to the bucket (an S3 export only). */
export type ExportState = 'waiting' | 'starting' | 'running' | 'uploading' | 'finished' | 'failed';

/** What a job needs of the storage connections: the connection as a write target. */
export interface StorageResolver {
  resolve(id: string): Promise<{ name: string; target: S3Target; prefix: string } | { error: string }>;
}

export interface ExportJob {
  jobId: string;
  /** What the job exports: a playlist, or one clip (#183). */
  kind: ExportKind;
  /** The playlist's id, for a playlist export. */
  playlistId?: string;
  /** The clip's id, for a clip export. */
  clipId?: string;
  /** The camera's label, for a clip export, when it could be read. */
  camera?: string;
  /** The playlist's or clip's name, which names the downloaded file. */
  name: string;
  /** How many enabled entries the export plays (1 for a clip). */
  clips: number;
  state: ExportState;
  /** Playing time of the enabled entries, each at its own speed, in ms. */
  totalMs: number;
  /** 0 to 1: elapsed real time over the playing time, never above 0.99 until the file is ready. */
  progress: number;
  error?: string;
  /** The file's path in Strom's media folder, once it is there. */
  file?: string;
  /** `local` (the browser downloads the file), or the id of the storage connection the file goes to. */
  destination: string;
  /** The storage connection's name, for an S3 export. */
  connectionName?: string;
  /** The bucket and the object key, for an S3 export, once the upload has started. */
  bucket?: string;
  key?: string;
  /** A failed upload whose file is still in Strom: the retry route uploads it again without rendering again. */
  retryable?: boolean;
  /** Which way the job rendered: one offline player (faster than real time) or the real-time player. Absent while it waits. */
  path?: ExportPath;
  /** A finished local export whose file is no longer kept: it was downloaded in full, or its time ran out. Absent while the file is there. */
  fileGone?: FileGone;
}

export type FileGone = 'downloaded' | 'expired';

export type ExportKind = 'playlist' | 'clip';

export type ExportPath = 'offline' | 'realtime';

/** A refusal to start: the route answers it with `status`. */
export class ExportRefused extends Error {
  constructor(readonly status: 409 | 422, message: string) {
    super(message);
  }
}

/** Playing time of the enabled entries in ms, each at its own speed (a 50 % entry takes twice its clip length). */
export function playingMs(items: RunnerItem[]): number {
  let ns = 0;
  for (const it of items) {
    if (!it.enabled) continue;
    ns += Number(BigInt(it.outT) - BigInt(it.inT)) / it.speed;
  }
  return Math.round(ns / 1e6);
}

export interface ExportRequest {
  /** One of `playlistId` and `clipId` says what is exported. */
  playlistId?: string;
  clipId?: string;
  camera?: string;
  name: string;
  /** The file's name (`Name.mp4`): the object key of an S3 export is made from it. */
  fileName?: string;
  /** The id of a storage connection. Left out: local disk. */
  destination?: string;
  items: RunnerItem[];
  endAction?: EndAction;
  /** The playlist's fade-in and fade-out, ms (0 is off). Left out for a clip export. */
  fades?: { fadeInMs: number; fadeOutMs: number };
  /** The playlist's video fade-in and fade-out. */
  videoFades?: { videoFadeIn: VideoFade; videoFadeOut: VideoFade };
  tams: { authMode: 'osc' | 'static'; isOsc: boolean };
  /** The store the entries are read from. With it the job checks each entry's range before it builds the flow and, when Strom fails, looks for a gap in the recording. */
  store?: Pick<TamsClient, 'get'>;
}

interface Internal {
  job: ExportJob;
  /** What to run, kept while the job waits its turn. */
  req: ExportRequest;
  enabled: RunnerItem[];
  /** The first enabled entry's recorded frame rate, which the file is made at. Absent when the store does not tell it. */
  frameRate?: Rational;
  /** The size the offline flow scales to, when the entries' pictures differ (#313). */
  scaleTo?: string;
  /** What Strom takes for the sound, read once for a playlist export. A clip export sends none of it. */
  audio: AudioFeatures;
  /** Strom has `video_transitions`. */
  videoTransitions: boolean;
  /** The setup (flow built, playing) in progress, so a cancel can wait for it. */
  setup?: Promise<void>;
  /** The operator cancelled it: nothing of it may change its state any more. */
  cancelled?: boolean;
  flowId?: string;
  playingSince?: number;
  runner?: PlaylistRunner;
  /** Stops listening to Strom's events (the offline path waits for the end of the stream there). */
  unsubscribe?: () => void;
  guard?: ReturnType<typeof setTimeout>;
  /** Deletes the file when it has been kept for `EXPORT_KEEP_MS`. */
  expiry?: ReturnType<typeof setTimeout>;
  /** The file went to the bucket in full (and was deleted from Strom): the job is finished, not expired. */
  uploaded?: boolean;
  /** Cancels the upload in progress. */
  uploadAbort?: AbortController;
  /** The file has been deleted (or its deletion was tried): a download is answered "expired". */
  expired?: boolean;
  /** A browser has had the whole file. */
  downloaded?: boolean;
  /** The offline attempt was refused and is being replaced by the real-time export. */
  fallingBack?: boolean;
  /** A failure is being torn down; the state turns `failed` when the flow is gone. */
  failing?: boolean;
}

export interface ExportsOptions {
  /** Strom's event stream. The offline export (#182) ends on its `PipelineEos`; without it every export is real time. */
  events?: Pick<StromEvents, 'subscribe'>;
  encoderPreference?: EncoderPreference;
  oscAccessToken?: string;
  timing?: Timing;
  /** How long past the playing time a run may take before it is failed, in ms (default one minute). */
  graceMs?: number;
  debug?: (message: string) => void;
  /** Where a cleanup failure is logged. A cleanup never throws. */
  warn?: (message: string) => void;
  /** How long a finished file is kept, in ms (default `EXPORT_KEEP_MS`). */
  keepMs?: number;
  /** The storage connections, to resolve an S3 destination. */
  storage?: StorageResolver;
  /** The size of one upload part in bytes (default 16 MiB; tests make it small). */
  partSize?: number;
  /** The longest wait for a clip that ends just past what the store holds, and how often it is read again, in ms (as playback: 10 s and 500 ms). */
  liveEdgeWaitMs?: number;
  liveEdgePollMs?: number;
}

const requestMs = 10_000;

/** The gap tolerance for a clip whose recorded frame rate is not known: one frame at 25 fps. */
const UNKNOWN_FRAME_NS = 40_000_000n;

/** One frame at `rate` in ns, rounded up: a hole in the recording longer than one of the clip's frames is a gap. */
const frameNs = (rate: Rational | undefined): bigint => {
  if (!rate) return UNKNOWN_FRAME_NS;
  const num = BigInt(rate.numerator);
  return (1_000_000_000n * BigInt(rate.denominator ?? 1) + num - 1n) / num;
};

/** What the store says about a stream's picture. Empty when the store cannot be read. */
async function recordedVideo(store: ExportRequest['store'], streamId: string | undefined): Promise<VideoParameters> {
  if (!store || !streamId) return {};
  const read = (id: string) => store.get<Flow>(`/flows/${id}`);
  try {
    // A member that cannot be read leaves what the flow says itself.
    return await videoParameters(await read(streamId), (id) => read(id).catch(() => undefined));
  } catch {
    return {};
  }
}

const positiveInteger = (n: number | undefined): n is number => n !== undefined && Number.isInteger(n) && n > 0;

/** The frame rate a stream was recorded at, as the store's exact fraction. `undefined` when the store does not tell it or cannot be read. */
async function recordedFrameRate(store: ExportRequest['store'], streamId: string | undefined): Promise<Rational | undefined> {
  const rate = (await recordedVideo(store, streamId)).frameRate;
  return rate && positiveInteger(rate.numerator) && positiveInteger(rate.denominator ?? 1) ? rate : undefined;
}

/**
 * The size (`WxH`) the entries' pictures must be scaled to (#313): the first entry's, when every entry's size is known and they are not all
 * the same. `undefined` when they are, or when any size cannot be read.
 */
async function mixedSizeTarget(store: ExportRequest['store'], enabled: RunnerItem[]): Promise<string | undefined> {
  const sizes = await Promise.all([...new Set(enabled.map((i) => i.streamId))].map(async (id) => {
    const { frameWidth, frameHeight } = await recordedVideo(store, id);
    return positiveInteger(frameWidth) && positiveInteger(frameHeight) ? `${frameWidth}x${frameHeight}` : undefined;
  }));
  // The set keeps the entries' order, so the first size is the first enabled entry's.
  return sizes.every((s) => s !== undefined) && new Set(sizes).size > 1 ? sizes[0] : undefined;
}

/** Strom's end-of-stream event for a flow, as `{ type: 'PipelineEos', data: { flow_id } }`. */
const isFlowEvent = (ev: { type: string; data?: Record<string, unknown> }, type: string, flowId: string | undefined) => ev.type === type && flowId !== undefined && ev.data?.['flow_id'] === flowId;

/** The encoder's bitrate in kbit/s for a frame rate (#269): 8000 up to 30 fps and when the rate is not known, 12000 up to 60 fps, 20000 above. */
const bitrateFor = (rate: Rational | undefined): number => {
  const fps = rate ? rate.numerator / (rate.denominator ?? 1) : 0;
  return fps > 60 ? 20_000 : fps > 30 ? 12_000 : 8000;
};

/** The properties of the export's `builtin.videoenc`: the encoder choice and the bitrate. The file import (#238) encodes with the same, giving no rate. */
export const exportVideoEncProperties = (encoderPreference: EncoderPreference = 'auto', frameRate?: Rational) => ({ encoder_preference: encoderPreference, bitrate: bitrateFor(frameRate), keyframe_interval: 50, quality_preset: 'medium' });

/** The Strom flow of one export. `scaleTo` (`WxH`, offline only) is the one size that pictures of different sizes are fitted to (#313). */
export function buildExportFlow(jobId: string, name: string, firstSource: string, tams: { authMode: 'osc' | 'static' }, encoderPreference: EncoderPreference = 'auto', offlineClips?: string, compactMp4 = false, frameRate?: Rational, scaleTo?: string) {
  // Without `output_framerate` a timeline player runs at its source's own rate.
  const output = frameRate ? { output_framerate: `${frameRate.numerator}/${frameRate.denominator ?? 1}` } : {};
  const scale = offlineClips !== undefined ? scaleTo : undefined;
  // One offline player renders the whole list faster than real time (#182): its own group is empty (Strom refuses a shared one), and no layout or live-follow settings apply.
  const player = offlineClips !== undefined
    ? { mode: 'timeline', pacing: 'offline', source: firstSource, clips: offlineClips, auth_mode: tams.authMode, ...output, audio: true, ...(scale ? { layout_changes: true } : {}) }
    : { mode: 'timeline', group: exportGroupOf(jobId), source: firstSource, auth_mode: tams.authMode, ...output, audio: true, layout_changes: true, follow_live: false };
  return {
    id: randomUUID(),
    name: `Open Replay export: ${name}`.slice(0, 100),
    properties: { description: `Open Replay export ${jobId}`, ephemeral: false },
    elements: [],
    blocks: [
      {
        id: 'clipx', block_definition_id: 'builtin.media_player', name: 'Export player',
        properties: player,
        position: { x: 100, y: 100 },
      },
      // Video Format pins square pixels, so a picture of another shape is fitted inside this size.
      ...(scale ? [{ id: 'size_x', block_definition_id: 'builtin.videoformat', name: 'Size of the export', properties: { resolution: scale }, position: { x: 250, y: 100 } }] : []),
      { id: 'enc_x', block_definition_id: 'builtin.videoenc', name: 'Enc export', properties: exportVideoEncProperties(encoderPreference, frameRate), position: { x: 400, y: 100 } },
      { id: 'aenc_x', block_definition_id: 'builtin.audioenc', name: 'Audio enc export', properties: { codec: 'aac' }, position: { x: 400, y: 220 } },
      // No splitting (the size and time limits are 0), so the playlist is one file.
      // `compact_mp4` (#247) drops the reserved `moov` padding, but the file is only playable after an end of stream: the offline path alone.
      { id: 'rec_x', block_definition_id: 'builtin.recorder', name: 'Recorder', properties: { container: 'mp4', num_video_tracks: 1, num_audio_tracks: 1, output_dir: `${EXPORT_DIR}/${jobId}`, filename_prefix: 'export', max_size_time_secs: 0, max_size_mb: 0, max_duration_mins: 0, ...(offlineClips !== undefined && compactMp4 ? { compact_mp4: true } : {}) }, position: { x: 700, y: 160 } },
    ],
    links: [
      ...(scale ? [{ from: 'clipx:video_out', to: 'size_x:video_in' }, { from: 'size_x:video_out', to: 'enc_x:video_in' }] : [{ from: 'clipx:video_out', to: 'enc_x:video_in' }]),
      { from: 'enc_x:encoded_out', to: 'rec_x:video_in_0' },
      { from: 'clipx:audio_out', to: 'aenc_x:audio_in' },
      { from: 'aenc_x:encoded_out', to: 'rec_x:audio_in_0' },
    ],
  };
}

/**
 * The `clips` property of the offline player: a JSON string of `{source, in, out, speed, audio_tracks?}` per enabled item, in order. `source` is the
 * entry's own camera (the player's `source` is only the first one's). `in` and `out` are the `t` values the runner sends. `audio_tracks` follows the entry's channels (ADR-0022): absent leaves it out (all tracks), an empty list is `[]` (silent).
 * `fades` is given when Strom has `audio_transitions`: each item but the first then has its `transition`, the first the fade-in and the last the fade-out.
 * Without it none of the three is sent, as Strom refuses a field it does not know.
 * `videoFades` is given when Strom has `video_transitions`, and does the same for `video_transition`, `video_fade_in` and `video_fade_out`.
 */
export function offlineClips(items: RunnerItem[], fades?: { fadeInMs: number; fadeOutMs: number }, videoFades?: Partial<NonNullable<ExportRequest['videoFades']>>): string {
  const enabled = items.filter((i) => i.enabled);
  return JSON.stringify(enabled.map((i, at) => ({
    source: i.source, in: i.inT, out: i.outT, speed: i.speed,
    ...(i.audioChannels ? { audio_tracks: i.audioChannels } : i.audio === false ? { audio_tracks: [] } : {}),
    ...(fades ? stromAudioFields({ transition: at > 0 ? i.transition : undefined, fadeInMs: at === 0 ? fades.fadeInMs : 0, fadeOutMs: at === enabled.length - 1 ? fades.fadeOutMs : 0 }) : {}),
    ...(videoFades ? stromVideoFields({ videoTransition: at > 0 ? i.videoTransition : undefined, videoFadeIn: at === 0 ? videoFades.videoFadeIn : undefined, videoFadeOut: at === enabled.length - 1 ? videoFades.videoFadeOut : undefined }) : {}),
  })));
}

/** An old Strom refuses the `source` of a clips item at the start of the flow, as serde's "unknown field `source`" in the reply's `details`. */
export const refusesClipSource = (status: number, body: Record<string, unknown>): boolean =>
  (status === 400 || status === 500) && JSON.stringify(body).includes('unknown field `source`');

/** Strom refuses a clip list whose pictures are not all one size, after the start, as a `PipelineError` that names `layout_changes`. */
export const refusesPictureSize = (message: string): boolean => message.includes('layout_changes');

export const exportGroupOf = (jobId: string) => `export-${jobId}`;

/** The export jobs of this process, in the order they came in: at most one runs at a time, the others wait. A finished file is deleted after its download, or after `EXPORT_KEEP_MS`. */
export class PlaylistExports {
  private readonly jobs = new Map<string, Internal>();
  /** Ids of finished jobs whose file is gone and that are no longer in `jobs`, so a download can say "expired" and not "unknown". */
  private readonly goneIds = new Set<string>();

  constructor(private readonly strom: StromClient, private readonly opts: ExportsOptions = {}) {}

  get(jobId: string): ExportJob | undefined {
    const e = this.jobs.get(jobId);
    return e ? this.view(e) : undefined;
  }

  /** True when this job's file has been deleted (after its download or its time), so a download is answered 410. */
  expired(jobId: string): boolean {
    return this.goneIds.has(jobId) || this.jobs.get(jobId)?.expired === true;
  }

  /** The jobs in the order they came in (a Map keeps its insertion order). */
  list(): ExportJob[] {
    return [...this.jobs.values()].map((e) => this.view(e));
  }

  private active(): Internal | undefined {
    return [...this.jobs.values()].find((e) => e.job.state === 'starting' || e.job.state === 'running');
  }

  private view(e: Internal): ExportJob {
    const { job } = e;
    if (job.state === 'finished' && e.expired && !e.uploaded) return { ...job, progress: 1, fileGone: e.downloaded ? 'downloaded' : 'expired' };
    if (job.state === 'finished' || job.state === 'uploading') return { ...job, progress: 1 };
    if (job.state === 'failed' && job.file) return e.expired ? { ...job, progress: 1, retryable: false, error: EXPORT_EXPIRED } : { ...job, progress: 1, retryable: true };
    if (job.state === 'running' && e.playingSince !== undefined && job.totalMs > 0) return { ...job, progress: Math.min(0.99, (Date.now() - e.playingSince) / job.totalMs) };
    return { ...job };
  }

  /** Check the limits and start the job. Returns at once; the flow is built and played in the background. */
  start(req: ExportRequest): ExportJob {
    const enabled = req.items.filter((i) => i.enabled);
    if (enabled.length === 0) throw new ExportRefused(409, req.clipId ? 'The clip has nothing to export.' : 'The playlist has no enabled clips to export.');
    const totalMs = playingMs(req.items);
    if (totalMs > MAX_EXPORT_MS) {
      const min = (ms: number) => `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
      throw new ExportRefused(422, `${req.clipId ? 'The clip' : 'The playlist'} plays for ${min(totalMs)}, which is more than an export takes (${min(MAX_EXPORT_MS)}). Untick or shorten entries and try again.`);
    }
    if (this.jobs.size >= MAX_EXPORT_JOBS) throw new ExportRefused(409, `There are already ${MAX_EXPORT_JOBS} exports in the list. Remove finished ones (Clear finished), then export again.`);
    const jobId = randomUUID().slice(0, 8);
    const destination = req.destination ?? LOCAL_DESTINATION;
    const e: Internal = { req, enabled, audio: NO_AUDIO_FEATURES, videoTransitions: false, job: { jobId, destination, kind: req.clipId ? 'clip' : 'playlist', ...(req.clipId ? { clipId: req.clipId } : req.playlistId ? { playlistId: req.playlistId } : {}), ...(req.camera ? { camera: req.camera } : {}), name: req.name, clips: enabled.length, state: 'waiting', totalMs, progress: 0 } };
    this.jobs.set(jobId, e);
    this.pump();
    return this.view(e);
  }

  /** Start the oldest waiting job when none is running: one export at a time (it is one Strom flow), in the order they came in. */
  private pump(): void {
    if (this.active()) return;
    const e = [...this.jobs.values()].find((j) => j.job.state === 'waiting');
    if (!e) return;
    e.job.state = 'starting';
    e.setup = this.run(e, e.req, e.enabled).catch((err: unknown) => this.fail(e, err));
  }

  /**
   * Cancel a waiting job (it never runs), stop a running one (its flow is taken down, its file removed and the next job starts) or
   * drop a finished or failed one (its file is deleted). Returns false when there is no such job.
   */
  async cancel(jobId: string): Promise<boolean> {
    const e = this.jobs.get(jobId);
    if (!e || e.cancelled) return false;
    e.cancelled = true;
    e.uploadAbort?.abort();
    clearTimeout(e.guard);
    clearTimeout(e.expiry);
    e.unsubscribe?.();
    if (e.job.state === 'starting' || e.job.state === 'running') {
      void e.runner?.stop().catch(() => undefined);
      await e.setup;
      await this.teardown(e);
      await this.deleteDir(e);
    } else if (e.job.file) {
      await this.removeFile(e);
    }
    this.jobs.delete(jobId);
    if (e.job.file) this.rememberGone(jobId);
    this.pump();
    return true;
  }

  /** Delete what is left of a job's folder in Strom's media folder. Never throws. */
  private async deleteDir(e: Internal): Promise<void> {
    const dir = `${EXPORT_DIR}/${e.job.jobId}`;
    try {
      const listed = await this.strom.request(`/api/media?path=${encodeURIComponent(dir)}`, { timeoutMs: requestMs });
      if (!listed.ok) return;
      for (const f of entriesOf(listed.body).filter((x) => !x.is_directory && isPlainName(x.name))) await this.deleteMedia('file', `${dir}/${f.name}`);
      await this.deleteMedia('directory', dir);
    } catch (err) {
      this.warn(`Export cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async run(e: Internal, req: ExportRequest, enabled: RunnerItem[]): Promise<void> {
    const { strom } = this;
    await this.cleanAll();
    if (e.cancelled) return;
    await this.checkRanges(e, req, enabled);
    if (e.cancelled) return;
    e.frameRate = await recordedFrameRate(req.store, enabled[0]!.streamId);
    if (e.cancelled) return;
    // A Strom that renders a clip list offline: one offline player for the whole list, whatever its cameras (#224). Otherwise the real-time export below.
    // An unreadable definition throws here, which fails the job.
    const offline = this.opts.events !== undefined && await mediaPlayerHasClips(strom, requestMs);
    if (e.cancelled) return;
    // Only the offline flow ends with an end of stream, so only it may write a compact MP4 (#247).
    const compactMp4 = offline && await recorderHasCompactMp4(strom, requestMs);
    if (e.cancelled) return;
    if (offline) e.scaleTo = await mixedSizeTarget(req.store, enabled);
    if (e.cancelled) return;
    if (!req.clipId) ({ audio: e.audio, videoTransitions: e.videoTransitions } = await readPlayerFeatures(strom, requestMs));
    if (e.cancelled) return;
    return this.build(e, req, enabled, offline, compactMp4);
  }

  /**
   * ADR-0023 decision 2: the file means what playback means, so an entry whose media the store no longer holds is refused for the same
   * reason (the range check playback runs), before any flow is built. Throws the reason, which fails the job.
   */
  private async checkRanges(e: Internal, req: ExportRequest, enabled: RunnerItem[]): Promise<void> {
    if (!req.store) return;
    const playable = enabled.flatMap((i) => (i.streamId ? [{ name: i.name, streamId: i.streamId, inT: i.inT, outT: i.outT }] : []));
    const refused = await findRangeRefusal(req.store as TamsClient, playable, { liveEdgeWaitMs: this.opts.liveEdgeWaitMs ?? 10_000, liveEdgePollMs: this.opts.liveEdgePollMs ?? 500 });
    if (refused) throw new Error(exportRefusalMessage(refused));
  }

  /**
   * Strom says only that "a general stream error" happened (the reason is in a debug field it does not send). The recording is read for the
   * cause instead: the first hole of more than one recorded frame in an entry's segments gives the clip's name and the UTC time the media is
   * missing from. `undefined` when none is found or the store cannot be read; the caller then keeps Strom's text.
   */
  private async gapReason(e: Internal): Promise<string | undefined> {
    const store = e.req.store;
    if (!store) return undefined;
    try {
      for (const it of e.enabled) {
        if (!it.streamId) continue;
        const at = await findGapNs(store, it.streamId, it.inT, it.outT, frameNs(await recordedFrameRate(store, it.streamId)));
        if (at !== null) return `Clip "${it.name}": media missing at ${utcClock(at)}, the recording has a gap.`;
      }
    } catch {
      // The diagnosis is best effort: Strom's text stands.
    }
    return undefined;
  }

  /** Build and start the export flow, offline or real time. An offline refusal that an older Strom gives (the clip `source`) falls back to real time. */
  private async build(e: Internal, req: ExportRequest, enabled: RunnerItem[], offline: boolean, compactMp4 = false): Promise<void> {
    const { strom } = this;
    const { jobId } = e.job;
    e.job.path = offline ? 'offline' : 'realtime';
    // Listen before the flow exists, so the connection is up long before its end of stream.
    if (offline) e.unsubscribe = this.opts.events!.subscribe((ev) => this.onEvent(e, ev));
    const flow = buildExportFlow(jobId, req.name, enabled[0]!.source, req.tams, this.opts.encoderPreference, offline ? offlineClips(enabled, e.audio.transitions ? (req.fades ?? { fadeInMs: 0, fadeOutMs: 0 }) : undefined, e.videoTransitions ? (req.videoFades ?? {}) : undefined) : undefined, compactMp4, e.frameRate, e.scaleTo);
    const created = await strom.request('/api/flows', { method: 'POST', json: flow, timeoutMs: requestMs });
    const flowId = ((created.body['flow'] as { id?: string } | undefined)?.id ?? created.body['id']) as string | undefined;
    if (!flowId) throw new Error(`Strom would not create the export flow: ${JSON.stringify(created.body).slice(0, 200)}`);
    e.flowId = flowId;
    if (e.cancelled) return;
    if (req.tams.isOsc) await strom.request(`/api/osc/pat/${flowId}`, { method: 'PUT', json: { pat: this.opts.oscAccessToken }, timeoutMs: requestMs });
    const started = await strom.request(`/api/flows/${flowId}/start`, { method: 'POST', timeoutMs: requestMs });
    if (!started.ok) {
      if (offline && refusesClipSource(started.status, started.body)) return this.fallBack(e);
      throw new Error(`Strom would not start the export (${started.status}).`);
    }
    if (offline) return this.playOffline(e);
    await waitPlaying(strom, flowId, this.opts.timing ?? START_TIMING);
    if (e.cancelled) return;
    // The flow plays before its clip player has read its sources; Strom refuses a cue with 409 until the group has media.
    const link = new StromReplayLink(strom, flowId, exportGroupOf(jobId));
    const wait = this.opts.timing ?? START_TIMING;
    const hasMedia = await link.awaitMedia(wait.timeoutMs, wait.pollMs);
    if (e.cancelled) return;
    if (!hasMedia) throw new Error(`The export player did not get its media within ${Math.round(wait.timeoutMs / 1000)} s.`);
    const runner = new PlaylistRunner(link, req.items, {
      endAction: 'freeze', autoPlay: true, ...e.audio, ...req.fades, videoTransitions: e.videoTransitions, ...req.videoFades, debug: this.opts.debug, warn: (m) => this.warn(m),
      onChange: (s) => {
        if (e.cancelled || e.job.state === 'failed' || e.job.state === 'finished') return;
        if (s.state === 'finished') void this.finish(e).catch((err: unknown) => this.fail(e, err));
        else if (s.state === 'failed' || s.state === 'stopped') this.fail(e, new Error(s.error ?? 'The playlist stopped playing before the end.'));
      },
    });
    e.runner = runner;
    await runner.start();
    if (e.cancelled) return;
    e.playingSince = Date.now();
    if (e.job.state === 'starting') e.job.state = 'running';
    // A run that never ends (Strom stalls) must not hold the one export slot for ever.
    e.guard = setTimeout(() => void this.failWithCause(e, new Error('The export did not finish in time.')), e.job.totalMs + (this.opts.graceMs ?? 60_000));
  }

  /**
   * Strom refused the offline flow (an old Strom that does not know a clip's `source`, or pictures of different sizes): take that flow and its
   * event subscription down, then run the real-time export once. The job's state goes back to starting until that player plays.
   */
  private async fallBack(e: Internal): Promise<void> {
    if (e.fallingBack || e.cancelled) return;
    e.fallingBack = true;
    clearTimeout(e.guard);
    e.unsubscribe?.();
    e.unsubscribe = undefined;
    // `cancel` and `fail` wait on / follow the setup, so the replacement run is the setup from here on.
    const again = (async () => {
      await this.teardown(e);
      await this.deleteDir(e);
      if (e.cancelled || e.job.state === 'failed' || e.job.state === 'finished') return;
      e.playingSince = undefined;
      e.job.state = 'starting';
      await this.build(e, e.req, e.enabled, false);
    })();
    e.setup = again.catch((err: unknown) => this.fail(e, err));
    await again;
  }

  /** The offline flow is started: it renders on its own and Strom says `PipelineEos` when the last clip is done (a `PipelineError` fails it). */
  private playOffline(e: Internal): void {
    if (e.cancelled || e.job.state === 'failed' || e.job.state === 'finished') return;
    e.playingSince = Date.now();
    if (e.job.state === 'starting') e.job.state = 'running';
    // A missed end of stream (the event lost, Strom stalled) must not hold the one export slot for ever.
    e.guard = setTimeout(() => void this.failWithCause(e, new Error('The export did not finish in time.')), e.job.totalMs + (this.opts.graceMs ?? 60_000));
  }

  private onEvent(e: Internal, ev: { type: string; data?: Record<string, unknown> }): void {
    if (e.cancelled || e.failing || e.job.state === 'failed' || e.job.state === 'finished') return;
    if (isFlowEvent(ev, 'PipelineEos', e.flowId)) {
      e.unsubscribe?.();
      void this.finish(e).catch((err: unknown) => this.fail(e, err));
    } else if (isFlowEvent(ev, 'PipelineError', e.flowId)) {
      if (!e.fallingBack && refusesPictureSize(String(ev.data?.['error'] ?? ''))) {
        void this.fallBack(e).catch((err: unknown) => this.fail(e, err));
        return;
      }
      void this.failWithCause(e, new Error(`Strom reported an error while rendering the export: ${String(ev.data?.['error'] ?? 'unknown error')}`));
    }
  }

  /** The playlist has played to its end: close the file, then take the flow down. */
  private async finish(e: Internal): Promise<void> {
    const { strom } = this;
    clearTimeout(e.guard);
    e.unsubscribe?.();
    if (e.cancelled) return;
    await strom.request(`/api/flows/${e.flowId}/stop`, { method: 'POST', timeoutMs: requestMs });
    const dir = `${EXPORT_DIR}/${e.job.jobId}`;
    const listed = await strom.request(`/api/media?path=${encodeURIComponent(dir)}`, { timeoutMs: requestMs });
    const files = ((listed.body['entries'] as { name: string; path: string; is_directory: boolean; size: number }[] | undefined) ?? []).filter((f) => !f.is_directory && f.name.endsWith('.mp4') && f.size > 0);
    const file = files.sort((a, b) => a.name.localeCompare(b.name))[0];
    await this.teardown(e);
    if (e.cancelled) return;
    if (!file) throw new Error('Strom wrote no file for the export.');
    e.job.file = file.path;
    if (e.job.destination === LOCAL_DESTINATION) {
      e.job.state = 'finished';
      this.keep(e);
    } else {
      e.job.state = 'uploading';
      void this.upload(e);
    }
    this.pump();
  }

  /** Nobody may download (or retry) it: the file goes after a while anyway. The timer never keeps the process alive. */
  private keep(e: Internal): void {
    clearTimeout(e.expiry);
    e.expiry = setTimeout(() => void this.removeFile(e), this.opts.keepMs ?? EXPORT_KEEP_MS);
    e.expiry.unref();
  }

  /**
   * Stream the finished file from Strom into the bucket (#232). Success deletes the file from Strom; a failure keeps it for the usual time and
   * leaves the job `failed` with a readable reason, and `retryUpload` tries again. Never throws.
   */
  private async upload(e: Internal): Promise<void> {
    clearTimeout(e.expiry);
    e.expiry = undefined;
    e.job.state = 'uploading';
    delete e.job.error;
    const abort = new AbortController();
    e.uploadAbort = abort;
    let target: Pick<S3Target, 'bucket'> | undefined;
    try {
      const dest = await this.opts.storage?.resolve(e.job.destination);
      if (!dest) throw new Error('Storage connections are not available.');
      if ('error' in dest) throw new Error(dest.error);
      target = dest.target;
      e.job.connectionName = dest.name;
      e.job.bucket = dest.target.bucket;
      const name = e.req.fileName ?? `${e.req.name}.mp4`;
      const dot = name.lastIndexOf('.');
      // A fresh suffix for each attempt: a second export of the same name never overwrites the first.
      const key = `${dest.prefix}${dot > 0 ? name.slice(0, dot) : name}-${randomUUID().slice(0, 8)}${dot > 0 ? name.slice(dot) : ''}`;
      e.job.key = key;
      const file = await this.openFile(e);
      if (!file?.ok || !file.body) throw new Error('Strom could not hand over the file.');
      await putObjectMultipart(dest.target, key, file.body, { partSize: this.opts.partSize ?? S3_PART_SIZE, contentType: 'video/mp4', signal: abort.signal });
      if (e.cancelled) return;
      e.uploaded = true;
      // The file is in the bucket whole: it goes from Strom, and only then is the job finished.
      await this.removeFile(e);
      if (!e.cancelled) e.job.state = 'finished';
    } catch (err) {
      if (e.cancelled) return;
      e.job.error = target ? describeUploadFailure(err, target) : err instanceof Error ? err.message : String(err);
      e.job.state = 'failed';
      this.keep(e);
    } finally {
      e.uploadAbort = undefined;
    }
  }

  /** Upload a failed export's file again, without rendering again. False when the job is not a failed upload with its file still there. */
  retryUpload(jobId: string): boolean {
    const e = this.jobs.get(jobId);
    if (!e || e.cancelled || e.expired || e.job.state !== 'failed' || !e.job.file || e.job.destination === LOCAL_DESTINATION) return false;
    e.job.state = 'uploading';
    void this.upload(e);
    return true;
  }

  private rememberGone(jobId: string): void {
    this.goneIds.add(jobId);
    // Bounded: an id is only needed to tell "expired" from "unknown" for a while.
    if (this.goneIds.size > 100) this.goneIds.delete(this.goneIds.values().next().value as string);
  }

  private warn(message: string): void {
    try { (this.opts.warn ?? this.opts.debug)?.(message); } catch { /* logging must not fail a cleanup */ }
  }

  /** Delete one path in Strom's media folder. Returns whether it is gone (a 404 counts as gone). Never throws. */
  private async deleteMedia(kind: 'file' | 'directory', path: string): Promise<boolean> {
    try {
      const res = await this.strom.request(`/api/media/${kind}/${encodePath(path)}`, { method: 'DELETE', timeoutMs: requestMs });
      if (res.ok || res.status === 404) return true;
      this.warn(`Export cleanup: Strom answered ${res.status} deleting the ${kind} ${path}.`);
    } catch (err) {
      this.warn(`Export cleanup: deleting the ${kind} ${path} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return false;
  }

  /** Delete a job's file, then its folder (Strom removes an empty folder only). The job answers "expired" from here on. Never throws. */
  private async removeFile(e: Internal): Promise<void> {
    clearTimeout(e.expiry);
    e.expiry = undefined;
    const file = e.job.file;
    if (!file || e.expired) return;
    e.expired = true;
    if (await this.deleteMedia('file', file)) await this.deleteMedia('directory', `${EXPORT_DIR}/${e.job.jobId}`);
  }

  /** The browser has the whole file: delete it now. Called by the file route when the response has ended in full. */
  async downloaded(jobId: string): Promise<void> {
    const e = this.jobs.get(jobId);
    if (!e) return;
    // Also when the keep time ran out while the file was being sent: the browser has all of it.
    e.downloaded = true;
    await this.removeFile(e);
  }

  /**
   * Empty the export folder: the files of every job folder in it, then the folders. Touches nothing outside `open-replay-exports`
   * and skips the folder of every job the API still tracks (running, or finished and not yet downloaded or expired). A missing export folder is already clean. Logs failures, never throws.
   */
  async cleanAll(): Promise<void> {
    try {
      const listed = await this.strom.request(`/api/media?path=${encodeURIComponent(EXPORT_DIR)}`, { timeoutMs: requestMs });
      if (listed.status === 404) return;
      if (!listed.ok) return this.warn(`Export cleanup: Strom answered ${listed.status} listing ${EXPORT_DIR}.`);
      // The folder of every job still tracked stays: a finished file waits for its download.
      const busy = new Set(this.jobs.keys());
      for (const d of entriesOf(listed.body).filter((x) => x.is_directory && isPlainName(x.name) && !busy.has(x.name))) {
        const dir = `${EXPORT_DIR}/${d.name}`;
        const inner = await this.strom.request(`/api/media?path=${encodeURIComponent(dir)}`, { timeoutMs: requestMs });
        if (inner.status === 404) continue;
        if (!inner.ok) { this.warn(`Export cleanup: Strom answered ${inner.status} listing ${dir}.`); continue; }
        let all = true;
        for (const f of entriesOf(inner.body).filter((x) => !x.is_directory && isPlainName(x.name))) {
          if (!(await this.deleteMedia('file', `${dir}/${f.name}`))) all = false;
        }
        if (all) await this.deleteMedia('directory', dir);
      }
    } catch (err) {
      this.warn(`Export cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Fails the job with the cause found in the recording when there is one, else with `err` (Strom's own text). */
  private async failWithCause(e: Internal, err: Error): Promise<void> {
    if (e.cancelled || e.failing || e.job.state === 'failed' || e.job.state === 'finished') return;
    // Stop the second event and the guard from failing it again while the store is read.
    clearTimeout(e.guard);
    e.unsubscribe?.();
    const reason = await this.gapReason(e);
    this.fail(e, reason ? new Error(reason) : err);
  }

  /**
   * The job reads `failed`, and frees the export slot, only once its flow is gone: a new export must not overlap a
   * dying flow. Until then it keeps its state (`starting` or `running`) and `active()` still counts it.
   */
  private fail(e: Internal, err: unknown): void {
    if (e.cancelled || e.failing || e.job.state === 'failed' || e.job.state === 'finished') return;
    e.failing = true;
    clearTimeout(e.guard);
    e.unsubscribe?.();
    void e.runner?.stop().catch(() => undefined);
    void this.teardown(e).finally(() => {
      clearTimeout(e.guard);
      e.job.error = err instanceof Error ? err.message : String(err);
      e.job.state = 'failed';
      this.pump();
    });
  }

  /** The flow of a job ends with it, whatever the outcome. */
  private async teardown(e: Internal): Promise<void> {
    const id = e.flowId;
    if (!id) return;
    e.flowId = undefined;
    await this.strom.request(`/api/flows/${id}/stop`, { method: 'POST', timeoutMs: requestMs }).catch(() => undefined);
    await this.strom.request(`/api/flows/${id}`, { method: 'DELETE', timeoutMs: requestMs }).catch(() => undefined);
  }

  /** Open the finished file in Strom for streaming to the browser. */
  async open(jobId: string): Promise<Response | null> {
    const e = this.jobs.get(jobId);
    return e ? this.openFile(e) : null;
  }

  private async openFile(e: Internal): Promise<Response | null> {
    const file = e.job.file;
    if (!file || e.expired) return null;
    return fetch(`${this.strom.url}/api/media/file/${encodePath(file)}`, { headers: this.strom.authHeaders });
  }
}

/** A readable reason for a failed upload: the store's refusal in words, or the message of an error of our own. Never carries the secret key. */
const describeUploadFailure = (err: unknown, target: Pick<S3Target, 'bucket'>): string => {
  if (err instanceof Error && err.name !== 'S3Error' && err.name !== 'TypeError' && err.name !== 'TimeoutError' && err.name !== 'AbortError') return err.message;
  return describeS3Failure(err, target);
};

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

interface MediaEntry { name: string; is_directory: boolean }
const entriesOf = (body: Record<string, unknown>): MediaEntry[] => (Array.isArray(body['entries']) ? (body['entries'] as MediaEntry[]) : []).filter((x) => typeof x?.name === 'string');
/** A single path segment: nothing that could leave the export folder. */
const isPlainName = (n: string) => n !== '' && n !== '.' && n !== '..' && !/[\\/]/.test(n);
