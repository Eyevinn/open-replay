import WebSocket from 'ws';
import type { AudioTransition, VideoTransition } from '../db/library-types.js';
import type { ClipPlayerState, EndAction, LinkEvent, QueueItem, ReplayLink, TransitionSettings, VideoFade, VideoTransitionSettings } from './playlist-runner.js';
import { replayAudioCommand, type StromClient } from './strom.js';

/** Strom answered a replay command with an error status. */
class StromRefusal extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** How long `awaitCue` waits and how often it looks. Below Strom's own 10 s give-up for a source switch. A value of its own so a test can shorten it. */
export const CUE_WAIT = { timeoutMs: 8000, pollMs: 100 };

const TRANSITION_TYPES: Record<AudioTransition['type'], string> = { cut: 'cut', mix: 'mix', fadeIn: 'fade_in', fadeOut: 'fade_out', vFade: 'v_fade' };
const TRANSITION_CURVES: Record<AudioTransition['curve'], string> = { equalPower: 'equal_power', linear: 'linear' };

/**
 * The audio fields of a clip as Strom takes them, on `cue`, `cue_next` and the items of the offline `clips`. A field with no value is left out.
 * `duration_ms` is always sent: left out, Strom reads it as 0, which is a cut. Strom refuses any other field of `transition`.
 */
export function stromAudioFields(a: { audio_tracks?: number[] | undefined; transition?: TransitionSettings | undefined; fadeInMs?: number | undefined; fadeOutMs?: number | undefined }): Record<string, unknown> {
  const t = a.transition;
  return {
    ...(a.audio_tracks ? { audio_tracks: a.audio_tracks } : {}),
    ...(t ? { transition: { type: TRANSITION_TYPES[t.type], duration_ms: t.durationMs, alignment: t.alignment, offset_ms: t.offsetMs, curve: TRANSITION_CURVES[t.curve] } } : {}),
    ...(a.fadeInMs ? { fade_in_ms: a.fadeInMs } : {}),
    ...(a.fadeOutMs ? { fade_out_ms: a.fadeOutMs } : {}),
  };
}

const VIDEO_TYPES: Record<VideoTransition['type'], string> = { cut: 'cut', mix: 'mix', wipe: 'wipe', fadeIn: 'fade_in', fadeOut: 'fade_out', vFade: 'v_fade' };
const WIPE_DIRECTIONS: Record<VideoTransition['wipeDirection'], string> = { leftToRight: 'left_to_right', rightToLeft: 'right_to_left' };
const stromVideoFade = (f: VideoFade) => ({ duration_ms: f.durationMs, color: f.color });

/**
 * The video fields of a clip as Strom takes them (#332), on `cue`, `cue_next` and the items of the offline `clips`. A field with no value, and a
 * fade of 0 ms, is left out. `color` goes with the three fade types only and `direction` with a wipe only. Strom refuses any other field.
 */
export function stromVideoFields(v: { videoTransition?: VideoTransitionSettings | undefined; videoFadeIn?: VideoFade | undefined; videoFadeOut?: VideoFade | undefined }): Record<string, unknown> {
  const t = v.videoTransition;
  const colour = t && (t.type === 'fadeIn' || t.type === 'fadeOut' || t.type === 'vFade');
  return {
    ...(t ? { video_transition: { type: VIDEO_TYPES[t.type], duration_ms: t.durationMs, alignment: t.alignment, curve: t.curve, ...(colour ? { color: t.fadeColour } : {}), ...(t.type === 'wipe' ? { direction: WIPE_DIRECTIONS[t.wipeDirection] } : {}) } } : {}),
    ...(v.videoFadeIn?.durationMs ? { video_fade_in: stromVideoFade(v.videoFadeIn) } : {}),
    ...(v.videoFadeOut?.durationMs ? { video_fade_out: stromVideoFade(v.videoFadeOut) } : {}),
  };
}

/**
 * A clip player of a Strom flow, over Strom's replay API: commands and state by REST, events by the group's WebSocket.
 *
 * The queue commands are Strom's (ADR-0002), as its author confirmed on 2026-11-27 for `feat/open-replay-integration`
 * at 15390f51: `cue {source, in, out, end_action, client_ref}`, `cue_next` with the same fields plus `speed`, events
 * `{type: "event", event: "item_started" | "ended" | "source_failed" | "live" | ..., client_ref, event_seq}`, and a state
 * with `queue.clip_ref` and `queue.waiting`. This file is the only place that knows those names.
 */
export class StromReplayLink implements ReplayLink {
  private readonly base: string;

  constructor(
    private readonly strom: StromClient,
    private readonly flowId: string,
    private readonly group: string,
    private readonly reconnectMs = 1000,
  ) {
    this.base = `/api/replay/${flowId}/${encodeURIComponent(group)}`;
  }

  private async command(cmd: Record<string, unknown>): Promise<void> {
    const r = await this.strom.request(`${this.base}/command`, { method: 'POST', json: cmd });
    if (!r.ok) {
      // Strom's reply is `{ error, details }`: the code and the reason (an older build may send `message`).
      const code = typeof r.body['error'] === 'string' ? r.body['error'] : null;
      const reason = typeof r.body['details'] === 'string' ? r.body['details'] : typeof r.body['message'] === 'string' ? r.body['message'] : null;
      const detail = code && reason && reason !== code ? `${code} (${reason})` : (reason ?? code ?? `status ${r.status}`);
      const hint = (cmd['cmd'] === 'cue' || cmd['cmd'] === 'cue_next') && 'source' in cmd && r.status === 400 ? ' (this Strom may not take a source in a cue yet)' : '';
      throw new StromRefusal(`Strom refused ${String(cmd['cmd'])} on ${this.group}: ${detail}${hint}`, r.status);
    }
  }

  /** A `cue` takes no `transition` and no `video_transition`: there is no clip before it. */
  cue(item: QueueItem): Promise<void> {
    const { transition: _none, videoTransition: _noVideo, ...rest } = item;
    return this.command({ cmd: 'cue', source: item.source, in: { t: item.in }, out: { t: item.out }, end_action: item.end_action, client_ref: item.client_ref, ...stromAudioFields(rest), ...stromVideoFields(rest) });
  }

  /** Move the cursor to an instant of the group's axis. The cue is kept when it holds that instant (Strom's REPLAY_API.md at 4a6690f1). */
  seek(t: string): Promise<void> {
    return this.command({ cmd: 'seek', to: { t } });
  }

  /** Point the player at another source where it is: the cue, the cursor and the play state stay (Strom's `source`). */
  switchSource(source: string): Promise<void> {
    return this.command({ cmd: 'source', source });
  }

  /** Audio on or off for what the player plays next and from now on (ADR-0018). `channels` (ADR-0022) picks the camera's channels, sent as `audio_tracks`; left out, the player plays all of them. The JSON is `replayAudioCommand` in strom.ts. */
  async setAudio(on: boolean, channels?: number[]): Promise<'on-off' | void> {
    try {
      await this.command(replayAudioCommand(on, channels));
    } catch (err) {
      if (!channels || !(err instanceof StromRefusal) || err.status !== 400) throw err;
      // A Strom without channel selection refuses the whole command for the unknown `audio_tracks`, `on` too. Send the on/off alone:
      // an empty list is silent, any other list is heard (its first track). Not remembered: each command finds out for itself.
      await this.command(replayAudioCommand(channels.length > 0));
      return 'on-off';
    }
  }

  /** `end_action` and `client_ref` change the cue's end without moving it (Strom's REPLAY_API.md: `play` keeps the cue and the cursor). Never `until`, which sets a new cue. */
  play(speed: number, change?: { endAction?: EndAction; clientRef?: string }): Promise<void> {
    return this.command({ cmd: 'play', speed, ...(change?.endAction ? { end_action: change.endAction } : {}), ...(change?.clientRef ? { client_ref: change.clientRef } : {}) });
  }

  /** A `cue_next` takes no `fade_in_ms` and no `video_fade_in`: the playlist fade-in is on the run's first `cue`. With `replace` the queue is emptied first, in one command. */
  queue(item: QueueItem, opts: { replace?: boolean } = {}): Promise<void> {
    const { fadeInMs: _none, videoFadeIn: _noVideo, ...rest } = item;
    return this.command({ cmd: 'cue_next', source: item.source, in: { t: item.in }, out: { t: item.out }, speed: item.speed, end_action: item.end_action, client_ref: item.client_ref, ...stromAudioFields(rest), ...stromVideoFields(rest), ...(opts.replace ? { replace: true } : {}) });
  }

  /** Empty the queue. The clip playing goes on to its out point and its end action (Strom's REPLAY_API.md). */
  clearQueue(): Promise<void> {
    return this.command({ cmd: 'clear_queue' });
  }

  pause(): Promise<void> {
    return this.command({ cmd: 'pause' });
  }

  /** Strom's `live` without `margin_ms` keeps the group's margin; it drops the cue and empties the queue. */
  live(): Promise<void> {
    return this.command({ cmd: 'live' });
  }

  /**
   * Stop where it is. `uncue` drops the cue but keeps the queue, and keeps the cursor and the speed too (Strom's
   * REPLAY_API.md at 15390f51), so the queue goes first and the player is paused last: otherwise it plays on past the clip.
   */
  async stop(): Promise<void> {
    await this.clearQueue();
    await this.command({ cmd: 'uncue' });
    await this.command({ cmd: 'pause' });
  }

  /**
   * Strom's `cue {source}` returns at once; the player then fetches and decodes the new source and shows its last picture until it
   * has the frame. A `play` sent before that runs the clip's clock while the old picture is still on screen, so the clip starts late.
   * This waits until the switch is done. It gives up after `timeoutMs` (Strom itself gives up at 10 s) and does not fail.
   */
  async settle(timeoutMs = 8000, pollMs = 100): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const s = await this.state().catch(() => null);
      if (!s?.switching) return;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  /**
   * Wait until the cue just sent shows its first frame, so a cut to the player and a `play` start on it and not on the picture
   * that was there before. Ready is all three of: no angle switching (`pending_source`), `queue.clip_ref` is the cue's `client_ref`,
   * and `on_air.at` is the cue's `in` (Strom moves `on_air` only when a tick found the frame for the cursor, and a cue parks the
   * cursor on `in`). A cue on the source the angle already shows never sets `pending_source`, so `on_air` is what tells it.
   * Resolves true when ready, false when `timeoutMs` ran out (below Strom's own 10 s give-up for a switch). Never throws; a state
   * that cannot be read counts as not ready.
   */
  async awaitCue(item: QueueItem, timeoutMs = CUE_WAIT.timeoutMs, pollMs = CUE_WAIT.pollMs): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const s = await this.state().catch(() => null);
      if (s && cueIsOnAir(s, item)) return true;
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  /**
   * Wait until the group has media: Strom refuses every command with 409 until then, and a `cue {source}` until the time domain
   * is known (REPLAY_API.md). Ready is `time_domain` `tai` and `motion` not null. Resolves true when ready, false when `timeoutMs`
   * ran out. Never throws; a state that cannot be read counts as not ready.
   */
  async awaitMedia(timeoutMs: number, pollMs: number): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const r = await this.strom.request(this.base + '/state').catch(() => null);
      if (r?.ok && groupHasMedia(r.body)) return true;
      if (Date.now() >= until) return false;
      await new Promise((res) => setTimeout(res, pollMs));
    }
  }

  async state(): Promise<ClipPlayerState> {
    const r = await this.strom.request(`${this.base}/state`);
    if (!r.ok) throw new Error(`Strom answered ${r.status}`);
    return readClipState(r.body);
  }

  subscribe(onEvent: (e: LinkEvent) => void, onResync: () => void): () => void {
    const wsUrl = `${this.strom.url.replace(/^http/, 'ws')}${this.base}/ws`;
    let ws: WebSocket | undefined;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      ws = new WebSocket(wsUrl, { headers: this.strom.authHeaders });
      ws.on('message', (raw) => {
        const e = readEvent(raw.toString());
        if (e === 'lagged') onResync();
        else if (e) onEvent(e);
      });
      ws.on('error', () => undefined); // 'close' follows
      ws.on('close', () => {
        if (closed) return;
        retry = setTimeout(() => {
          open();
          onResync(); // events may have been missed while it was down
        }, this.reconnectMs);
      });
    };
    open();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  }
}

/** Two instants on the group's axis (ns, decimal strings) are the same one. Compared as numbers, so `"0100"` equals `"100"`; text that is not a number only equals itself. */
function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return false;
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return a === b;
  }
}

/** The group has read its media: the time domain is known (`tai`) and there is a `motion`. */
export function groupHasMedia(body: Record<string, unknown>): boolean {
  return body['time_domain'] === 'tai' && body['motion'] != null;
}

/** The cue of `item` is held and its first frame is going out: see `awaitCue`. */
export function cueIsOnAir(s: ClipPlayerState, item: QueueItem): boolean {
  return !s.switching && s.currentRef === item.client_ref && sameInstant(s.onAirAt, item.in) && sameInstant(s.cueIn, item.in);
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined);

/** `motion.cursor.at.t` and `motion.cue.in.t` / `out.t` are instants on the group's axis. `queue.clip_ref` is the clip the group holds as its cue (else null), `queue.waiting` how many are queued behind it. `motion` is null until there is media. */
export function readClipState(body: Record<string, unknown>): ClipPlayerState {
  const q = obj(body['queue']);
  const motion = obj(body['motion']);
  const cue = obj(motion?.['cue']);
  const angles = Array.isArray(body['angles']) ? (body['angles'] as unknown[]) : [];
  return {
    switching: angles.some((a) => obj(a)?.['pending_source'] != null),
    currentRef: str(q?.['clip_ref']),
    queued: num(q?.['waiting']),
    speed: num(motion?.['speed']),
    cursor: str(obj(obj(motion?.['cursor'])?.['at'])?.['t']),
    cueIn: str(obj(cue?.['in'])?.['t']),
    cueOut: str(obj(cue?.['out'])?.['t']),
    onAirAt: str(obj(obj(body['on_air'])?.['at'])?.['t']),
  };
}

/** Whether this Strom can switch a player's source in a cue (`source_switch`) and queue the next clip (`cue_next`): the replay API's `features`. */
export async function readQueueFeatures(strom: StromClient): Promise<{ sourceSwitch: boolean; cueNext: boolean }> {
  const r = await strom.request('/api/replay');
  const features = Array.isArray(r.body['features']) ? (r.body['features'] as unknown[]) : [];
  return { sourceSwitch: features.includes('source_switch'), cueNext: features.includes('cue_next') };
}

/** What this Strom's replay player takes for the sound: `transition` and the fades (`audio_transitions`), and a clip's own `audio_tracks` on `cue` and `cue_next` (`clip_audio_tracks`). */
export interface AudioFeatures {
  transitions: boolean;
  clipTracks: boolean;
}

export const NO_AUDIO_FEATURES: AudioFeatures = { transitions: false, clipTracks: false };

/** What this Strom's replay player takes between clips: for the sound, and `video_transition` and the video fades (`video_transitions`). */
export interface PlayerFeatures {
  audio: AudioFeatures;
  videoTransitions: boolean;
}

/** Read from the replay API's `features`. A Strom without the replay API (404) has none; any other failed reply throws, so it is not read as a Strom without them. */
export async function readPlayerFeatures(strom: StromClient, timeoutMs?: number): Promise<PlayerFeatures> {
  const r = await strom.request('/api/replay', timeoutMs === undefined ? {} : { timeoutMs });
  if (!r.ok && r.status !== 404) throw new Error(`Strom answered ${r.status} when asked what it can do.`);
  const features = Array.isArray(r.body['features']) ? (r.body['features'] as unknown[]) : [];
  return { audio: { transitions: features.includes('audio_transitions'), clipTracks: features.includes('clip_audio_tracks') }, videoTransitions: features.includes('video_transitions') };
}

/** The audio part of `readPlayerFeatures`. */
export async function readAudioFeatures(strom: StromClient, timeoutMs?: number): Promise<AudioFeatures> {
  return (await readPlayerFeatures(strom, timeoutMs)).audio;
}

/** Whether this Strom's replay player can send each audio track on a pad of its own (`audio_out_tracks`): the replay API's `features`. */
export async function readAudioTracksFeature(strom: StromClient, timeoutMs: number): Promise<boolean> {
  const r = await strom.request('/api/replay', { timeoutMs });
  return Array.isArray(r.body['features']) && r.body['features'].includes('audio_out_tracks');
}

/** One WebSocket message as an event the runner understands, `'lagged'` when events were dropped, or null when it is not an event. */
export function readEvent(text: string): LinkEvent | 'lagged' | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (str(m['type']) === 'lagged') return 'lagged';
  if (str(m['type']) !== 'event') return null;
  const event = str(m['event']);
  if (event === 'item_started' || event === 'ended' || event === 'source_failed' || event === 'live') return { type: event, clientRef: str(m['client_ref']), seq: num(m['event_seq']), ...(str(m['error']) !== null ? { error: str(m['error'])! } : {}) };
  return null;
}
