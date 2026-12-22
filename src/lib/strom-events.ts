import WebSocket from 'ws';
import { meterOf, trackMeterOf, type Screen } from './replay-flow.js';
import type { StromClient } from './strom.js';

/** A frame of Strom's `/api/ws` event stream: `{ type, data }`. Only the tags this API reads are typed. */
export interface StromEvent {
  type: string;
  data?: Record<string, unknown>;
}

/** The loudness of a program, in dB, per channel (left, right). */
export interface Level {
  peak: number[];
  rms: number[];
}

/**
 * What a meter feed sends the Studio: the latest level of each screen's program. A screen is left out until its first frame.
 * In track mode (#271) `tracks` has one entry per audio track of each screen, track `k` at index `k`, null until that track has reported;
 * its length is the number of tracks from the first frame on. Without track mode there is no `tracks`.
 */
export type MeterFrame = Partial<Record<Screen, Level>> & { tracks?: Partial<Record<Screen, (Level | null)[]>> };

/** The floor of the scale, in dB: what silence and anything unreadable becomes (Strom's `audio_levels` floor too). */
export const FLOOR_DB = -120;
/** The first reconnect waits this long; each failure to get back doubles the wait, up to `MAX_RECONNECT_MS`. A connection that opened starts again from the first. */
const RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 30_000;
/** About 15 frames a second, whatever the meter's own interval is. */
export const METER_FEED_MS = 66;

type Listener = (event: StromEvent) => void;
/** Told when the socket to Strom opens (`true`) and when one that was open is lost (`false`). */
type StatusListener = (up: boolean) => void;

/**
 * One server-side connection to Strom's WebSocket (`/api/ws`, with the key from the server's environment, never the browser's),
 * shared by everyone who listens. It opens on the first listener, closes with the last, and after a drop reconnects with a backoff
 * (1 s, doubling to 30 s, from the first again once a connection opens) for as long as someone listens.
 */
export class StromEvents {
  private readonly listeners = new Set<Listener>();
  private socket: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly statuses = new Map<Listener, StatusListener>();
  /** Failures to get a connection since the last one that opened: the backoff doubles with each. */
  private failures = 0;

  constructor(private readonly strom: Pick<StromClient, 'url' | 'authHeaders'>, private readonly reconnectMs = RECONNECT_MS, private readonly maxReconnectMs = MAX_RECONNECT_MS) {}

  /** How many are listening. */
  get listenerCount(): number {
    return this.listeners.size;
  }

  /** Whether the socket to Strom is open or opening. */
  get connected(): boolean {
    return this.socket !== null;
  }

  /** Whether the socket to Strom is open now. */
  get up(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /**
   * Listen to every event. `onStatus`, when given, hears every time the socket opens (`true`, at once when it already is) and every time an open
   * one is lost (`false`): a listener that keeps state built from the events rebuilds it on `true`, since events were missed while it was down.
   * Returns the function that stops.
   */
  subscribe(listener: Listener, onStatus?: StatusListener): () => void {
    this.listeners.add(listener);
    if (onStatus) this.statuses.set(listener, onStatus);
    if (this.listeners.size === 1) this.connect();
    if (onStatus && this.up) onStatus(true);
    return () => {
      this.listeners.delete(listener);
      this.statuses.delete(listener);
      if (this.listeners.size === 0) this.disconnect();
    };
  }

  private connect(): void {
    if (this.socket || this.listeners.size === 0) return;
    const ws = new WebSocket(`${this.strom.url.replace(/^http/, 'ws')}/api/ws`, { headers: this.strom.authHeaders });
    this.socket = ws;
    ws.on('error', () => { /* the close that follows reconnects */ });
    let opened = false;
    ws.on('open', () => {
      opened = true;
      this.failures = 0;
      for (const s of [...this.statuses.values()]) s(true);
    });
    ws.on('message', (data) => {
      let event: StromEvent;
      try {
        event = JSON.parse(data.toString()) as StromEvent;
      } catch {
        return;
      }
      if (!event || typeof event.type !== 'string') return;
      for (const l of [...this.listeners]) l(event);
    });
    ws.on('close', () => {
      if (this.socket !== ws) return;
      this.socket = null;
      if (opened) for (const s of [...this.statuses.values()]) s(false);
      if (this.listeners.size > 0) {
        const wait = Math.min(this.reconnectMs * 2 ** this.failures, this.maxReconnectMs);
        this.failures++;
        this.timer = setTimeout(() => { this.timer = null; this.connect(); }, wait);
      }
    });
  }

  private disconnect(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.socket;
    this.socket = null;
    ws?.terminate();
  }
}

const db = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(FLOOR_DB, v) : FLOOR_DB);
const levels = (v: unknown): number[] | null => (Array.isArray(v) && v.length > 0 ? v.map(db) : null);

/** The meter reading in a `MeterData` event of the given flow's meter block (`meter_pgm` on the program bus, `meter_prv` on the preview bus), or null for any other event. dB, floored. */
export function programLevel(event: StromEvent, flowId: string, meterBlock: string): Level | null {
  if (event.type !== 'MeterData' || !event.data) return null;
  if (event.data['flow_id'] !== flowId || event.data['element_id'] !== meterBlock) return null;
  const peak = levels(event.data['peak']);
  const rms = levels(event.data['rms']);
  return peak && rms ? { peak, rms } : null;
}

/**
 * The meters of a replay as a feed (ADR-0019): the replay is one flow, and the program output's `meter_pgm` and the preview output's `meter_prv` report
 * as the two screens. Each `MeterData` of those blocks in the flow (and no other flow, so only the flow this API built) is kept, and `onFrame`
 * gets the latest of each about 15 times a second, only while something changed. `screens` says which meters the flow has, and `tracks` how many
 * track meters each has (#271): with any, a first frame with that many empty tracks is sent at once. Returns the function that stops the feed.
 */
export function meterFeed(events: StromEvents, flowId: string, screens: Screen[], onFrame: (frame: MeterFrame) => void, everyMs = METER_FEED_MS, tracks: Partial<Record<Screen, number>> = {}): () => void {
  let pending: MeterFrame | null = null;
  const latest: MeterFrame = {};
  for (const screen of screens) {
    const n = tracks[screen] ?? 0;
    if (n > 0) latest.tracks = { ...latest.tracks, [screen]: Array<Level | null>(n).fill(null) };
  }
  if (latest.tracks) onFrame({ ...latest });
  const timer = setInterval(() => {
    if (!pending) return;
    pending = null;
    onFrame({ ...latest });
  }, everyMs);
  const off = events.subscribe((event) => {
    for (const screen of screens) {
      const level = programLevel(event, flowId, meterOf(screen));
      if (level) {
        latest[screen] = level;
        pending = latest;
      }
      latest.tracks?.[screen]?.forEach((_, k, of) => {
        const track = programLevel(event, flowId, trackMeterOf(screen, k));
        if (track) {
          of[k] = track;
          pending = latest;
        }
      });
    }
  });
  return () => {
    clearInterval(timer);
    off();
  };
}
