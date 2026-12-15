import { randomUUID } from 'node:crypto';
import { PlaylistRunner, type EndAction, type RunnerItem } from './playlist-runner.js';
import { StromReplayLink } from './replay-link.js';
import type { EncoderPreference } from './replay-flow.js';
import { StromClient } from './strom.js';
import { START_TIMING, waitPlaying, type Timing } from './take.js';

/**
 * Exporting a playlist as an MP4 (#141). A job plays the playlist in a Strom flow of its own (never the operator's replay flow), in real time:
 * a clip player, an H.264 encoder and an AAC encoder, and Strom's Recorder block writing one MP4. The playlist is played by the same runner as
 * a normal playback, so entry order, In/Out, speed, skipped entries and each entry's Audio setting (ADR-0005, ADR-0018) mean the same here.
 * When the run is over the flow is taken down and the file is left in Strom's media folder, to be streamed to the browser.
 * The job makes the file first and hands it over after, so another destination can be added later.
 */

/** The longest playlist a v1 export takes, in playing time (each entry at its own speed). */
export const MAX_EXPORT_MS = 10 * 60 * 1000;

/** Where in Strom's media folder an export is written: one folder per job. */
export const EXPORT_DIR = 'open-replay-exports';

export type ExportState = 'starting' | 'running' | 'finished' | 'failed';

export interface ExportJob {
  jobId: string;
  playlistId: string;
  /** The playlist's name, which names the downloaded file. */
  name: string;
  state: ExportState;
  /** Playing time of the enabled entries, each at its own speed, in ms. */
  totalMs: number;
  /** 0 to 1: elapsed real time over the playing time, never above 0.99 until the file is ready. */
  progress: number;
  error?: string;
  /** The file's path in Strom's media folder, once it is there. */
  file?: string;
}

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
  playlistId: string;
  name: string;
  items: RunnerItem[];
  endAction?: EndAction;
  tams: { authMode: 'osc' | 'static'; isOsc: boolean };
}

interface Internal {
  job: ExportJob;
  flowId?: string;
  playingSince?: number;
  runner?: PlaylistRunner;
  guard?: ReturnType<typeof setTimeout>;
  /** A failure is being torn down; the state turns `failed` when the flow is gone. */
  failing?: boolean;
}

export interface ExportsOptions {
  encoderPreference?: EncoderPreference;
  oscAccessToken?: string;
  timing?: Timing;
  /** How long past the playing time a run may take before it is failed, in ms (default one minute). */
  graceMs?: number;
  debug?: (message: string) => void;
}

const requestMs = 10_000;

/** The Strom flow of one export. */
export function buildExportFlow(jobId: string, name: string, firstSource: string, tams: { authMode: 'osc' | 'static' }, encoderPreference: EncoderPreference = 'auto') {
  return {
    id: randomUUID(),
    name: `Open Replay export: ${name}`.slice(0, 100),
    properties: { description: `Open Replay export ${jobId}`, ephemeral: false },
    elements: [],
    blocks: [
      {
        id: 'clipx', block_definition_id: 'builtin.media_player', name: 'Export player',
        properties: { mode: 'timeline', group: exportGroupOf(jobId), source: firstSource, auth_mode: tams.authMode, output_framerate: '25/1', audio: true, layout_changes: true, follow_live: false },
        position: { x: 100, y: 100 },
      },
      { id: 'enc_x', block_definition_id: 'builtin.videoenc', name: 'Enc export', properties: { encoder_preference: encoderPreference, bitrate: 8000, keyframe_interval: 50, quality_preset: 'medium' }, position: { x: 400, y: 100 } },
      { id: 'aenc_x', block_definition_id: 'builtin.audioenc', name: 'Audio enc export', properties: { codec: 'aac' }, position: { x: 400, y: 220 } },
      // No splitting (the size and time limits are 0), so the playlist is one file.
      { id: 'rec_x', block_definition_id: 'builtin.recorder', name: 'Recorder', properties: { container: 'mp4', num_video_tracks: 1, num_audio_tracks: 1, output_dir: `${EXPORT_DIR}/${jobId}`, filename_prefix: 'export', max_size_time_secs: 0, max_size_mb: 0, max_duration_mins: 0 }, position: { x: 700, y: 160 } },
    ],
    links: [
      { from: 'clipx:video_out', to: 'enc_x:video_in' },
      { from: 'enc_x:encoded_out', to: 'rec_x:video_in_0' },
      { from: 'clipx:audio_out', to: 'aenc_x:audio_in' },
      { from: 'aenc_x:encoded_out', to: 'rec_x:audio_in_0' },
    ],
  };
}

export const exportGroupOf = (jobId: string) => `export-${jobId}`;

/** The export jobs of this process: at most one runs at a time, and the last finished one keeps its file until the next starts. */
export class PlaylistExports {
  private readonly jobs = new Map<string, Internal>();

  constructor(private readonly strom: StromClient, private readonly opts: ExportsOptions = {}) {}

  get(jobId: string): ExportJob | undefined {
    const e = this.jobs.get(jobId);
    return e ? this.view(e) : undefined;
  }

  private active(): Internal | undefined {
    return [...this.jobs.values()].find((e) => e.job.state === 'starting' || e.job.state === 'running');
  }

  private view(e: Internal): ExportJob {
    const { job } = e;
    if (job.state === 'finished') return { ...job, progress: 1 };
    if (job.state === 'running' && e.playingSince !== undefined && job.totalMs > 0) return { ...job, progress: Math.min(0.99, (Date.now() - e.playingSince) / job.totalMs) };
    return { ...job };
  }

  /** Check the limits and start the job. Returns at once; the flow is built and played in the background. */
  start(req: ExportRequest): ExportJob {
    const enabled = req.items.filter((i) => i.enabled);
    if (enabled.length === 0) throw new ExportRefused(409, 'The playlist has no enabled clips to export.');
    const totalMs = playingMs(req.items);
    if (totalMs > MAX_EXPORT_MS) {
      const min = (ms: number) => `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
      throw new ExportRefused(422, `The playlist plays for ${min(totalMs)}, which is more than an export takes (${min(MAX_EXPORT_MS)}). Untick or shorten entries and try again.`);
    }
    if (this.active()) throw new ExportRefused(409, 'Another export is running. Wait for it to finish, then export again.');
    // The previous export's file is no longer needed: only the last one is kept.
    for (const [id, old] of this.jobs) {
      this.jobs.delete(id);
      if (old.job.file) void this.strom.request(`/api/media/file/${encodePath(old.job.file)}`, { method: 'DELETE', timeoutMs: requestMs }).catch(() => undefined);
    }
    const jobId = randomUUID().slice(0, 8);
    const e: Internal = { job: { jobId, playlistId: req.playlistId, name: req.name, state: 'starting', totalMs, progress: 0 } };
    this.jobs.set(jobId, e);
    void this.run(e, req, enabled).catch((err: unknown) => this.fail(e, err));
    return this.view(e);
  }

  private async run(e: Internal, req: ExportRequest, enabled: RunnerItem[]): Promise<void> {
    const { strom } = this;
    const { jobId } = e.job;
    const flow = buildExportFlow(jobId, req.name, enabled[0]!.source, req.tams, this.opts.encoderPreference);
    const created = await strom.request('/api/flows', { method: 'POST', json: flow, timeoutMs: requestMs });
    const flowId = ((created.body['flow'] as { id?: string } | undefined)?.id ?? created.body['id']) as string | undefined;
    if (!flowId) throw new Error(`Strom would not create the export flow: ${JSON.stringify(created.body).slice(0, 200)}`);
    e.flowId = flowId;
    if (req.tams.isOsc) await strom.request(`/api/osc/pat/${flowId}`, { method: 'PUT', json: { pat: this.opts.oscAccessToken }, timeoutMs: requestMs });
    const started = await strom.request(`/api/flows/${flowId}/start`, { method: 'POST', timeoutMs: requestMs });
    if (!started.ok) throw new Error(`Strom would not start the export (${started.status}).`);
    await waitPlaying(strom, flowId, this.opts.timing ?? START_TIMING);
    const runner = new PlaylistRunner(new StromReplayLink(strom, flowId, exportGroupOf(jobId)), req.items, {
      endAction: 'freeze', autoPlay: true, debug: this.opts.debug,
      onChange: (s) => {
        if (e.job.state === 'failed' || e.job.state === 'finished') return;
        if (s.state === 'finished') void this.finish(e).catch((err: unknown) => this.fail(e, err));
        else if (s.state === 'failed' || s.state === 'stopped') this.fail(e, new Error(s.error ?? 'The playlist stopped playing before the end.'));
      },
    });
    e.runner = runner;
    await runner.start();
    e.playingSince = Date.now();
    if (e.job.state === 'starting') e.job.state = 'running';
    // A run that never ends (Strom stalls) must not hold the one export slot for ever.
    e.guard = setTimeout(() => this.fail(e, new Error('The export did not finish in time.')), e.job.totalMs + (this.opts.graceMs ?? 60_000));
  }

  /** The playlist has played to its end: close the file, then take the flow down. */
  private async finish(e: Internal): Promise<void> {
    const { strom } = this;
    clearTimeout(e.guard);
    await strom.request(`/api/flows/${e.flowId}/stop`, { method: 'POST', timeoutMs: requestMs });
    const dir = `${EXPORT_DIR}/${e.job.jobId}`;
    const listed = await strom.request(`/api/media?path=${encodeURIComponent(dir)}`, { timeoutMs: requestMs });
    const files = ((listed.body['entries'] as { name: string; path: string; is_directory: boolean; size: number }[] | undefined) ?? []).filter((f) => !f.is_directory && f.name.endsWith('.mp4') && f.size > 0);
    const file = files.sort((a, b) => a.name.localeCompare(b.name))[0];
    await this.teardown(e);
    if (!file) throw new Error('Strom wrote no file for the export.');
    e.job.file = file.path;
    e.job.state = 'finished';
  }

  /**
   * The job reads `failed`, and frees the export slot, only once its flow is gone: a new export must not overlap a
   * dying flow. Until then it keeps its state (`starting` or `running`) and `active()` still counts it.
   */
  private fail(e: Internal, err: unknown): void {
    if (e.failing || e.job.state === 'failed' || e.job.state === 'finished') return;
    e.failing = true;
    clearTimeout(e.guard);
    void e.runner?.stop().catch(() => undefined);
    void this.teardown(e).finally(() => {
      clearTimeout(e.guard);
      e.job.error = err instanceof Error ? err.message : String(err);
      e.job.state = 'failed';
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
    const file = this.jobs.get(jobId)?.job.file;
    if (!file) return null;
    return fetch(`${this.strom.url}/api/media/file/${encodePath(file)}`, { headers: this.strom.authHeaders });
  }
}

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');
