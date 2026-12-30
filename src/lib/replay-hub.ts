import WebSocket from 'ws';
import type { Db } from '../db/index.js';
import type { ClipEndAction, LayersOn } from '../db/replay-set-types.js';
import { hasLayer } from './graphics-keyer.js';
import { readClipEndAction, readLayersOn } from './clip-end-action.js';
import { camerasOf, cameraCount, cameraInputOf, clipGroupIn, flowIdInSource, flowOf, hasSwitcher, listFlows, type StromFlow } from '../routes/playback.js';
import { clipsOnPlayersOf, playerKey } from './clips-on-players.js';
import type { Services } from '../services.js';
import { baseGroupOf, prvGroupOf, SIDES, type Screen, type Side } from './replay-flow.js';
import { applyEvent, BEHIND_EVERY_MS, diff, emptyRaw, modeOf, NO_MODE, throttleMode, view, type InPoint, type LibraryList, type PlaylistView, type Raw, type ReplayView, type ServerMessage } from './replay-state.js';
import { readOnAir } from './roles.js';
import { runnersOf } from './runner-registry.js';
import { isActive } from './playlist-runner.js';
import { setSpeedsOf } from './set-speeds.js';
import { StromEvents, type StromEvent } from './strom-events.js';
import { limits, onAirOfProgram, readSwitcher } from './switcher.js';

/** The times the hub works to, in ms. A test makes them short. */
export interface HubTiming {
  /** Events that arrive within this time of each other (a Take is two) are sent as one `change`. */
  coalesceMs: number;
  /** A burst of flow events asks for one new read of Strom, this long after the last. */
  refreshMs: number;
  /** After a read of Strom failed, try again after this. */
  retryMs: number;
  /** The first wait before a lost replay socket is opened again; doubles up to 10 s. */
  socketRetryMs: number;
  /** How often Strom's replay socket is asked for the state (`state_ms`; Strom clamps it to 50..1000). */
  stateMs: number;
  /** How often the playlist runs are looked at. */
  playlistMs: number;
  /** The time behind live goes out at most this often. */
  behindMs: number;
  /** A snapshot waits this long, at most, for the first state of each group's replay socket, so that it carries the mode. */
  modeWaitMs: number;
}
export const HUB_TIMING: HubTiming = { coalesceMs: 10, refreshMs: 150, retryMs: 1000, socketRetryMs: 1000, stateMs: 100, playlistMs: 1000, behindMs: BEHIND_EVERY_MS, modeWaitMs: 400 };

export type Listener = (message: ServerMessage) => void;

/** The Strom events that say a flow came, went or changed: a new read of the flow list is due when one is of this replay's flow (or the replay has none). */
const FLOW_EVENTS = new Set(['FlowCreated', 'FlowStarted', 'FlowStopped', 'FlowDeleted', 'FlowUpdated']);

/** The playlist runs that own a clip player of the replay now: the first one of the replay, and the one of each group, or null. */
function playlistsOf(services: object, base: string): { first: PlaylistView | null; sides: Record<Side, PlaylistView | null> } {
  let first: PlaylistView | null = null;
  const sides: Record<Side, PlaylistView | null> = { a: null, b: null };
  for (const [key, run] of runnersOf(services).entries) {
    const group = key.split('/')[0]!;
    if (baseGroupOf(group) !== base) continue;
    const status = run.runner.status();
    if (!isActive(status.state)) continue;
    const playlist = { playlistId: run.playlistId, state: status.state, entryId: status.entryId, index: status.index, total: status.total };
    first ??= playlist;
    sides[group === prvGroupOf(base) ? 'b' : 'a'] = playlist;
  }
  return { first, sides };
}

/** The players of one group: its cameras' replay group, and its clip player's. */
type Player = 'cameras' | 'clip';
type PlayerId = `${Side}:${Player}`;

/** The In of the cue in a `state` message of Strom's replay socket, or null. */
const cueInOf = (message: Record<string, unknown>): string | null => {
  const t = (message['motion'] as { cue?: { in?: { t?: unknown } } } | null | undefined)?.cue?.in?.t;
  return typeof t === 'string' ? t : null;
};
/** The TAMS flow the player's angle shows, or null. */
const streamOf = (message: Record<string, unknown>): string | null => flowIdInSource((message['angles'] as { source?: unknown }[] | undefined)?.[0]?.source);

/** One socket to Strom's replay API for a group (`/api/replay/<flow>/<group>/ws`), opened again with a backoff when it is lost, until closed. */
class ModeSocket {
  private ws: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private closed = false;
  private settle!: () => void;
  /** Resolves with the first `state` the socket gets, or when it is lost first. */
  readonly first = new Promise<void>((resolve) => { this.settle = resolve; });

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly retryMs: number,
    private readonly on: { state: (message: Record<string, unknown>) => void; lost: () => void; ended: () => void },
  ) {
    this.connect();
  }

  private connect(): void {
    if (this.closed) return;
    const ws = new WebSocket(this.url, { headers: this.headers });
    this.ws = ws;
    ws.on('error', () => { /* the close that follows is handled */ });
    ws.on('open', () => { this.failures = 0; });
    ws.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString()) as Record<string, unknown>;
        if (message && message['type'] === 'state') {
          this.on.state(message);
          this.settle();
        }
      } catch {
        // not JSON: ignored
      }
    });
    ws.on('close', (code) => {
      if (this.ws !== ws || this.closed) return;
      this.ws = null;
      this.on.lost();
      this.settle();
      // 1001: Strom says the group ended (the flow stopped or was replaced): the flow list says what is there now.
      if (code === 1001) this.on.ended();
      this.timer = setTimeout(() => { this.timer = null; this.connect(); }, Math.min(this.retryMs * 2 ** this.failures++, 10_000));
    });
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.ws?.terminate();
    this.ws = null;
    this.settle();
  }
}

/** The state of one replay set and the clients that follow it. Lives while someone follows. */
class Feed {
  readonly listeners = new Set<Listener>();
  refs = 0;
  /** Resolves once the first read of Strom is in, so the first snapshot has something in it. */
  readonly ready: Promise<void>;
  private raw: Raw = emptyRaw();
  private current: ReplayView;
  private seq = 0;
  private closed = false;
  /** Set when the link to Strom was lost: the next time it is up the clients get a new snapshot. */
  private wasDown = false;
  /** Events applied so far; a read of Strom that overlapped one is read again (it may be older than the event). */
  private applied = 0;
  private chain: Promise<void> = Promise.resolve();
  private readonly sockets = new Map<PlayerId, { key: string; socket: ModeSocket }>();
  private readonly modeAt = new Map<PlayerId, number>();
  /** The last state each clip player's socket gave, to tell when it reaches live. */
  private readonly clipSeen = new Map<Side, Raw['modes'][Side]['state']>();
  /** The flow the sockets are for, to say which camera a clip player shows. */
  private flow: StromFlow | undefined;
  private offClips: (() => void) | null = null;
  private offRuns: (() => void) | null = null;
  private commitTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private playlistTimer: ReturnType<typeof setInterval> | null = null;
  private off: (() => void) | null = null;

  constructor(private readonly hub: ReplayHub, readonly base: string) {
    this.current = this.viewNow({ first: null, sides: { a: null, b: null } });
    this.ready = this.start();
  }

  snapshot(): ServerMessage {
    return { type: 'snapshot', seq: this.seq, state: this.current };
  }

  private async start(): Promise<void> {
    const events = this.hub.events;
    if (events) {
      this.off = events.subscribe((event) => this.onEvent(event), (up) => this.onStatus(up));
    }
    this.offClips = clipsOnPlayersOf(this.hub.services).onChange(() => this.commit());
    // A run that starts, moves on or ends is sent at once; the timer below is the backup.
    this.offRuns = runnersOf(this.hub.services).onChange(() => this.commitSoon());
    await this.refresh(true);
    if (this.closed) return;
    this.playlistTimer = setInterval(() => this.commit(), this.hub.timing.playlistMs);
    this.playlistTimer.unref();
  }

  close(): void {
    this.closed = true;
    this.off?.();
    this.offClips?.();
    this.offRuns?.();
    for (const t of [this.commitTimer, this.refreshTimer]) if (t) clearTimeout(t);
    if (this.playlistTimer) clearInterval(this.playlistTimer);
    this.dropSockets();
    this.listeners.clear();
  }

  // ---- what is sent ----

  /** Say which library lists changed. Not part of the state: no `seq` is taken. */
  libraryChanged(lists: LibraryList[]): void {
    this.broadcast({ type: 'library', groupId: this.base, lists });
  }

  private broadcast(message: ServerMessage): void {
    for (const l of [...this.listeners]) l(message);
  }

  /** Send what changed since the last message as a `change`, or the whole state as a `snapshot`. Nothing when nothing changed. */
  commit(snapshot = false): void {
    // Nothing goes out before the first snapshot: what is learned while the first read is on is part of it.
    if (this.closed || (!snapshot && this.seq === 0)) return;
    const next = this.viewNow(playlistsOf(this.hub.services, this.base));
    if (snapshot) {
      this.current = next;
      this.broadcast({ type: 'snapshot', seq: ++this.seq, state: next });
      return;
    }
    const changes = diff(this.current, next);
    if (changes.length === 0) return;
    this.current = next;
    this.broadcast({ type: 'change', seq: ++this.seq, changes });
  }

  private viewNow(runs: ReturnType<typeof playlistsOf>): ReplayView {
    const clips = clipsOnPlayersOf(this.hub.services);
    const id = (side: Side) => (this.raw.clipKeys[side] ? clips.get(this.raw.clipKeys[side]) : null);
    return view(this.raw, this.hub.activeScreenOf(this.base), runs.first, setSpeedsOf(this.hub.services).get(this.base), this.hub.inPointOf(this.base), this.hub.clipEndActionOf(this.base), { a: id('a'), b: id('b') }, runs.sides, this.hub.layersOnOf(this.base));
  }

  private commitSoon(): void {
    if (this.commitTimer) return;
    this.commitTimer = setTimeout(() => { this.commitTimer = null; this.commit(); }, this.hub.timing.coalesceMs);
  }

  // ---- what is learned ----

  private onEvent(event: StromEvent): void {
    if (this.closed) return;
    if (FLOW_EVENTS.has(event.type)) {
      const id = event.data?.['flow_id'];
      if (id === this.raw.flowId || !this.raw.running) this.refreshSoon();
      return;
    }
    const next = applyEvent(this.raw, event);
    if (next === this.raw) return;
    this.raw = next;
    this.applied++;
    this.commitSoon();
  }

  private onStatus(up: boolean): void {
    if (this.closed) return;
    if (up) {
      // Events were missed while it was down, and a Strom restart wipes flows: read it all again, and say so with a snapshot.
      const snapshot = this.wasDown;
      this.wasDown = false;
      void this.refresh(snapshot);
    } else {
      this.wasDown = true;
      this.dropSockets();
      this.raw = { ...this.raw, running: false, modes: { a: NO_MODE, b: NO_MODE }, clipModes: { a: NO_MODE, b: NO_MODE }, clipCameras: { a: null, b: null } };
      this.commit(true);
    }
  }

  private refreshSoon(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => { this.refreshTimer = null; void this.refresh(false); }, this.hub.timing.refreshMs);
  }

  /** Read the replay from Strom (the flow list, the switcher, the document's `onAir`), one read at a time. `snapshot`: send the result as a `snapshot` whether or not it differs. */
  refresh(snapshot: boolean): Promise<void> {
    const run = this.chain.then(() => this.read(snapshot));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async read(snapshot: boolean): Promise<void> {
    const { strom } = this.hub.services;
    if (this.closed) return;
    await this.hub.loadClipEndAction(this.base);
    await this.hub.loadLayersOn(this.base);
    if (!strom) return this.commit(snapshot || this.seq === 0);
    try {
      let flow: StromFlow | undefined;
      let next: Raw;
      // A read that overlapped an event may be older than it: read again (a few times at most).
      for (let attempt = 0; ; attempt++) {
        const mark = this.applied;
        flow = flowOf(await listFlows(strom), this.base);
        if (!flow) {
          next = emptyRaw(this.raw.onAir);
        } else {
          const sw = hasSwitcher(flow) ? await readSwitcher(strom, flow.id, limits.requestMs) : null;
          const cameras = cameraCount(flow);
          const program = sw?.program ?? null;
          const stored = await readOnAir(this.hub.db, this.base);
          const same = this.raw.flowId === flow.id;
          const found = flow;
          const clipKey = (side: Side) => {
            const group = clipGroupIn(found, side);
            return typeof group === 'string' ? playerKey(found.id, group) : null;
          };
          next = {
            running: true,
            flowId: flow.id,
            cameras,
            program,
            preview: sw?.preview ?? null,
            stripSet: sw?.stripSet ?? null,
            layers: { dsk1: hasLayer(flow.blocks, 1), dsk2: hasLayer(flow.blocks, 2) },
            onAir: onAirOfProgram(program, cameras, stored),
            modes: same ? this.raw.modes : { a: NO_MODE, b: NO_MODE },
            clipModes: same ? this.raw.clipModes : { a: NO_MODE, b: NO_MODE },
            clipCameras: same ? this.raw.clipCameras : { a: null, b: null },
            clipKeys: { a: clipKey('a'), b: clipKey('b') },
          };
        }
        if (this.applied === mark || attempt >= 2) break;
      }
      if (this.closed) return;
      this.raw = next;
      const opened = this.syncSockets(flow);
      // The mode comes on the replay sockets, which have only just been opened: give them a moment, so that the snapshot has it.
      if (opened.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(opened), new Promise((r) => { timer = setTimeout(r, this.hub.timing.modeWaitMs); })]);
        clearTimeout(timer);
      }
    } catch (err) {
      this.hub.log(`replay ${this.base}: could not read Strom: ${err instanceof Error ? err.message : String(err)}`);
      if (!this.closed) {
        this.refreshTimer ??= setTimeout(() => { this.refreshTimer = null; void this.refresh(false); }, this.hub.timing.retryMs);
        // A first read that failed still gives the first client a snapshot (the replay is not running as far as is known).
        if (this.seq === 0) this.commit(true);
      }
      return;
    }
    this.commit(snapshot || this.seq === 0);
  }

  // ---- the mode, from the replay sockets of each group's players ----

  /** Open the replay sockets the flow needs and close the others. Answers when each new one has had its first state. */
  private syncSockets(flow: StromFlow | undefined): Promise<void>[] {
    const opened: Promise<void>[] = [];
    this.flow = flow;
    for (const side of SIDES) {
      for (const player of ['cameras', 'clip'] as const) {
        const id: PlayerId = `${side}:${player}`;
        const group = !flow ? undefined : player === 'cameras' ? camerasOf(flow, side)[0]?.properties?.['group'] : clipGroupIn(flow, side);
        const key = flow && typeof group === 'string' ? playerKey(flow.id, group) : '';
        const have = this.sockets.get(id);
        if (have && have.key === key) continue;
        have?.socket.close();
        this.sockets.delete(id);
        if (!key || !flow || typeof group !== 'string') continue;
        const strom = this.hub.services.strom!;
        const url = `${strom.url.replace(/^http/, 'ws')}/api/replay/${encodeURIComponent(flow.id)}/${encodeURIComponent(group)}/ws?state_ms=${this.hub.timing.stateMs}`;
        const socket = new ModeSocket(url, strom.authHeaders, this.hub.timing.socketRetryMs, {
          state: (message) => (player === 'cameras' ? this.onState(side, message) : this.onClipState(side, key, message)),
          lost: () => this.lost(side, player),
          ended: () => this.refreshSoon(),
        });
        this.sockets.set(id, { key, socket });
        opened.push(socket.first);
        // A group of the flow before this one has no mode that carries over.
        this.modeAt.delete(id);
        if (player === 'clip') this.clipSeen.delete(side);
      }
    }
    return opened;
  }

  private dropSockets(): void {
    for (const { socket } of this.sockets.values()) socket.close();
    this.sockets.clear();
    this.clipSeen.clear();
  }

  private lost(side: Side, player: Player): void {
    this.modeAt.delete(`${side}:${player}`);
    if (player === 'cameras') return this.setMode(side, NO_MODE);
    this.clipSeen.delete(side);
    this.raw = { ...this.raw, clipModes: { ...this.raw.clipModes, [side]: NO_MODE }, clipCameras: { ...this.raw.clipCameras, [side]: null } };
    this.commit();
  }

  /** The reading to push for a player, or null when nothing changes. */
  private throttled(id: PlayerId, held: Raw['modes'][Side], message: Record<string, unknown>): Raw['modes'][Side] | null {
    const { mode, at } = throttleMode(held, modeOf(message), this.modeAt.get(id) ?? 0, Date.now(), this.hub.timing.behindMs);
    if (mode === held) return null;
    this.modeAt.set(id, at);
    return mode;
  }

  private onState(side: Side, message: Record<string, unknown>): void {
    if (this.closed) return;
    const mode = this.throttled(`${side}:cameras`, this.raw.modes[side], message);
    if (mode) this.setMode(side, mode);
  }

  private onClipState(side: Side, key: string, message: Record<string, unknown>): void {
    if (this.closed) return;
    const reading = modeOf(message);
    const run = runnersOf(this.hub.services).get(`${side === 'a' ? this.base : prvGroupOf(this.base)}/a`);
    clipsOnPlayersOf(this.hub.services).read(key, { state: reading.state, cueIn: cueInOf(message) }, this.clipSeen.get(side), run !== undefined && isActive(run.runner.status().state));
    if (reading.state !== null) this.clipSeen.set(side, reading.state);
    const stream = streamOf(message);
    const camera = stream && this.flow ? cameraInputOf(this.flow, side, stream) : null;
    const mode = this.throttled(`${side}:clip`, this.raw.clipModes[side], message);
    if (!mode && camera === this.raw.clipCameras[side]) return;
    this.raw = { ...this.raw, clipModes: { ...this.raw.clipModes, [side]: mode ?? this.raw.clipModes[side] }, clipCameras: { ...this.raw.clipCameras, [side]: camera } };
    this.commit();
  }

  private setMode(side: Side, mode: Raw['modes'][Side]): void {
    this.raw = { ...this.raw, modes: { ...this.raw.modes, [side]: mode } };
    setSpeedsOf(this.hub.services).note(this.base, side, mode.state);
    // A mode that changed goes at once.
    this.commit();
  }
}

/**
 * The shared state of the replays (ADR-0025): one `Feed` per replay set that has a client, built from Strom's event stream and each group's replay
 * socket, the active screen of each replay set (in memory, `prv` until set), its waiting In point (in memory), its "At clip end" (saved with the set) and the set speeds (`set-speeds.ts`). A client `subscribe`s and gets a `snapshot`, then `change`s.
 */
export class ReplayHub {
  readonly timing: HubTiming;
  /** Strom's event stream: the server's shared one, or one of the hub's own when the services have none. */
  readonly events: StromEvents | undefined;
  private readonly feeds = new Map<string, Feed>();
  private readonly active = new Map<string, Screen>();
  private readonly inPoints = new Map<string, InPoint>();
  /** "At clip end" as saved with each replay set, once read or set. */
  private readonly clipEndActions = new Map<string, ClipEndAction>();

  /** The layers that are on, as saved with each replay set, once read or set. */
  private readonly layersOn = new Map<string, LayersOn | null>();

  constructor(readonly deps: { services: Services; db: Db; log?: (message: string) => void }, timing: Partial<HubTiming> = {}) {
    this.timing = { ...HUB_TIMING, ...timing };
    this.events = deps.services.stromEvents ?? (deps.services.strom ? new StromEvents(deps.services.strom) : undefined);
  }

  get services(): Services {
    return this.deps.services;
  }
  get db(): Db {
    return this.deps.db;
  }
  log(message: string): void {
    this.deps.log?.(message);
  }

  /** Whether there is a Strom to follow. */
  get available(): boolean {
    return this.deps.services.strom !== undefined;
  }

  /** How many replay sets are being followed. */
  get following(): number {
    return this.feeds.size;
  }

  activeScreenOf(base: string): Screen {
    return this.active.get(base) ?? 'prv';
  }

  /** Make `screen` the replay set's active one and tell its clients. */
  setActiveScreen(base: string, screen: Screen): void {
    this.active.set(base, screen);
    this.feeds.get(base)?.commit();
  }

  inPointOf(base: string): InPoint | null {
    return this.inPoints.get(base) ?? null;
  }

  /** Keep the replay set's waiting In point (null: none) and tell its clients. */
  setInPoint(base: string, point: InPoint | null): void {
    if (point) this.inPoints.set(base, point);
    else this.inPoints.delete(base);
    this.feeds.get(base)?.commit();
  }

  /** A clip with In `inT` was saved for the replay set: when that is the waiting In, it is used up. */
  clipSaved(base: string, inT: string): void {
    if (this.inPoints.get(base)?.t === inT) this.setInPoint(base, null);
  }

  clipEndActionOf(base: string): ClipEndAction {
    return this.clipEndActions.get(base) ?? 'freeze';
  }

  /** Read "At clip end" from the replay set, once. A value set meanwhile wins; a failed read is logged and tried again with the next read. */
  async loadClipEndAction(base: string): Promise<void> {
    if (this.clipEndActions.has(base)) return;
    try {
      const saved = await readClipEndAction(this.db, base);
      if (!this.clipEndActions.has(base)) this.clipEndActions.set(base, saved);
    } catch (err) {
      this.log(`replay ${base}: could not read "At clip end": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** "At clip end" was saved with the replay set: tell its clients. */
  setClipEndAction(base: string, endAction: ClipEndAction): void {
    this.clipEndActions.set(base, endAction);
    this.feeds.get(base)?.commit();
  }

  layersOnOf(base: string): LayersOn | null {
    return this.layersOn.get(base) ?? null;
  }

  /** Read which layers are on from the replay set, once, so that it is still known after a restart of this API. */
  async loadLayersOn(base: string): Promise<void> {
    if (this.layersOn.has(base)) return;
    try {
      const saved = await readLayersOn(this.db, base);
      if (!this.layersOn.has(base)) this.layersOn.set(base, saved);
    } catch (err) {
      this.log(`replay ${base}: could not read the graphic layers: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A layer was turned on or off: tell the replay set's clients. */
  setLayersOn(base: string, layersOn: LayersOn): void {
    this.layersOn.set(base, layersOn);
    this.feeds.get(base)?.commit();
  }

  /** Keep the set speed of a group of the replay set and tell its clients. Nothing is sent to Strom. */
  setSetSpeed(base: string, side: Side, speed: number): void {
    setSpeedsOf(this.services).set(base, side, speed, this.feeds.has(base));
    this.feeds.get(base)?.commit();
  }

  /** Tell the clients of the replay set that saved lists of its library changed. `groupId` is the library's (the replay set's id). */
  libraryChanged(groupId: string, lists: LibraryList[]): void {
    this.feeds.get(baseGroupOf(groupId))?.libraryChanged(lists);
  }

  /**
   * Follow a replay set: `listener` gets a `snapshot` first, once the replay has been read from Strom, and then every `change` (or a new `snapshot`) in order.
   * Returns the function that stops following.
   */
  async subscribe(base: string, listener: Listener): Promise<() => void> {
    let feed = this.feeds.get(base);
    if (!feed) {
      feed = new Feed(this, base);
      this.feeds.set(base, feed);
    }
    const mine = feed;
    mine.refs++;
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      mine.listeners.delete(listener);
      if (--mine.refs === 0) {
        mine.close();
        if (this.feeds.get(base) === mine) this.feeds.delete(base);
      }
    };
    await mine.ready;
    if (done) return stop;
    mine.listeners.add(listener);
    listener(mine.snapshot());
    return stop;
  }

  /** A fresh snapshot for one client that asked for it (`resync`). */
  snapshotOf(base: string): ServerMessage | null {
    return this.feeds.get(base)?.snapshot() ?? null;
  }

  /** Stop every feed (the app is closing). */
  close(): void {
    for (const f of this.feeds.values()) f.close();
    this.feeds.clear();
  }
}
