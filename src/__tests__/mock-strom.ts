import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

/**
 * A stand-in for Strom's replay API with the clip queue of ADR-0002: `cue {source}`, `cue_next`, `clear_queue`,
 * `uncue`, the events `{type: "event", event: "item_started" | "ended" | "source_failed", client_ref}` and a state
 * with `queue.clip_ref` and `queue.waiting`, as the Strom author described them on 2026-11-27 (branch
 * `feat/open-replay-integration` at 15390f51). It is written from that description, not from Strom's code.
 * Where it is silent (whether `cue` clears the queue, whether the cue is still held after the last item freezes) this
 * mock chooses, and `replay-link.ts` is the one place to change when the real thing differs.
 *
 * Clip time runs at `timeScale` times real time, so a test can play minutes of clips in milliseconds.
 */

interface Item {
  source: string;
  in: string;
  out: string;
  speed: number;
  end_action: string;
  client_ref: string;
}

interface Group {
  flowId: string;
  name: string;
  current: Item | null;
  playing: boolean;
  /** The cursor, in ns on the group's axis, as of `since` when playing, else where it stands. */
  cursor: bigint;
  /** Real time (ms) the cursor was last set while playing. */
  since: number;
  live: boolean;
  queue: Item[];
  timer?: ReturnType<typeof setTimeout>;
  seq: number;
  sockets: Set<WebSocket>;
  /** Paused with no cue, at `cursor`: the state of the cameras' group after a seek. */
  parked?: boolean;
  /** The source of the last cue, which stays when the cue is dropped. */
  lastSource?: string;
}

export interface MockOptions {
  /** Real milliseconds per clip millisecond. 0.02 plays a 10 s clip in 200 ms. */
  timeScale?: number;
  /** Do not send `item_started` / `ended` over the WebSocket, as if they were lost. The state still tells the truth. */
  dropEvents?: boolean;
  /** The replay API's `features`. */
  features?: string[];
  /** After the last item freezes the cue is still held (the default), or released. */
  holdAtEnd?: boolean;
  /** A source Strom cannot switch to: starting an item with it sends `source_failed` and stops the chain. */
  failSource?: string;
}

const MS = 1_000_000n;

export class MockStrom {
  readonly commands: Record<string, unknown>[] = [];
  /** The `audio` commands, in order. */
  readonly audioCommands: Record<string, unknown>[] = [];
  /** `item_started` and `ended` as they happened, in order, whether or not they were sent. */
  readonly happened: string[] = [];
  /** The cuts of the groups' strip switchers it saw, as `ssa cut <input>` (`ssb` for group b: the group named `...-prv`). */
  readonly mixerCalls: string[] = [];
  /** The cuts of the two buses it saw, in order, as `busP cut <input>` and `busV cut <input>` (ADR-0016). */
  readonly busCalls: string[] = [];
  /** What the flow list reports as `gst_state`; set to `Paused` to see a flow that is not playing. */
  flowState = 'Playing';
  /** Refuse the next PATCH of this bus (a status code), once. */
  failBus: { bus: string; status: number } | null = null;
  private readonly program = new Map<string, number>();
  dropEvents: boolean;
  private readonly timeScale: number;
  /** A source switch in progress: how many state reads still report `pending_source`. */
  pendingStates = 0;
  /** How many of those were still left when `play` arrived. */
  pendingAtPlay: number | null = null;
  private readonly features: string[];
  private readonly holdAtEnd: boolean;
  private readonly failSource: string | undefined;
  /** The end of the recording, which every group reports as `range.live_edge`. */
  liveEdge = '1800000100000000000';
  private readonly groups = new Map<string, Group>();
  private server?: Server;
  private wss?: WebSocketServer;
  /** The sockets open on `/api/ws`, and the `authorization` header each connect carried, in order. */
  readonly eventSockets = new Set<WebSocket>();
  readonly eventAuth: string[] = [];
  /** The flows `/api/flows` lists with a `meter_pgm` block, as a replay flow built since ADR-0015 has. */
  readonly meterFlows = new Set<string>();

  constructor(opts: MockOptions = {}) {
    this.timeScale = opts.timeScale ?? 0.02;
    this.dropEvents = opts.dropEvents ?? false;
    this.features = opts.features ?? ['source_switch', 'cue_next'];
    this.holdAtEnd = opts.holdAtEnd ?? true;
    this.failSource = opts.failSource;
  }

  addGroup(flowId: string, name: string): void {
    this.groups.set(`${flowId}/${name}`, { flowId, name, current: null, playing: false, cursor: 0n, since: 0, live: false, queue: [], seq: 0, sockets: new Set() });
  }

  async listen(port = 0): Promise<string> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      const pathname = new URL(req.url ?? '/', 'http://x').pathname;
      if (pathname === '/api/ws') {
        // Strom's event stream (`StromEvent` frames), which the API reads for the level meters.
        return this.wss!.handleUpgrade(req, socket, head, (ws) => {
          this.eventAuth.push(String(req.headers.authorization ?? ''));
          this.eventSockets.add(ws);
          ws.on('close', () => this.eventSockets.delete(ws));
        });
      }
      const g = this.find(pathname);
      if (!g) return socket.destroy();
      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        g.sockets.add(ws);
        ws.on('close', () => g.sockets.delete(ws));
        ws.send(JSON.stringify({ type: 'state', ...this.state(g) }));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    for (const s of this.eventSockets) s.terminate();
    for (const g of this.groups.values()) {
      if (g.timer) clearTimeout(g.timer);
      for (const s of g.sockets) s.terminate();
    }
    this.wss?.close();
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
  }

  /** Send a frame on every `/api/ws` socket. */
  sendEvent(event: unknown): void {
    for (const s of this.eventSockets) s.send(JSON.stringify(event));
  }

  /** Drop every `/api/ws` socket, as a Strom restart does. */
  dropEventSockets(): void {
    for (const s of this.eventSockets) s.terminate();
  }

  /** Put a group (the cameras') at a position, live at 1x or paused on it, with no cue. `playing`: not live but playing at 1x behind the edge. */
  setRest(group: string, cursor: string, live: boolean, playing = false): void {
    for (const g of this.groups.values()) if (g.name === group) Object.assign(g, { cursor: BigInt(cursor), live, parked: !live && !playing, behind: !live && playing });
  }

  /** What the group is doing now. */
  playingRef(group: string): string | null {
    for (const g of this.groups.values()) if (g.name === group) return g.current?.client_ref ?? null;
    return null;
  }

  /** Items waiting in a group's queue. */
  waiting(group: string): number {
    for (const g of this.groups.values()) if (g.name === group) return g.queue.length;
    return 0;
  }

  // ---- HTTP ----

  private find(path: string): Group | undefined {
    const m = /^\/api\/replay\/([^/]+)\/([^/]+)/.exec(path);
    return m ? this.groups.get(`${m[1]}/${decodeURIComponent(m[2]!)}`) : undefined;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/api/replay') return send(200, { api_version: 2, features: this.features, groups: [...this.groups.values()].map((g) => ({ flow_id: g.flowId, group: g.name })) });
    if (path === '/api/flows') {
      const flows = new Map<string, { id: string; gst_state: string; blocks: unknown[] }>();
      for (const g of this.groups.values()) {
        const f = flows.get(g.flowId) ?? { id: g.flowId, gst_state: this.flowState, blocks: [] as unknown[] };
        // A flow is one flow with two groups (ADR-0016): group `studio-x` is a, `studio-x-prv` is b, and each has `-a` appended for its clip player.
        const clip = /-a$/.test(g.name);
        const side = /-prv(-a)?$/.test(g.name) ? 'b' : 'a';
        f.blocks.push({ id: clip ? `clip${side}` : `cam${side}1`, block_definition_id: 'builtin.media_player', properties: { group: g.name, mode: 'timeline', ...(clip ? {} : { source: 'tams+https://gw.test/flows/cam-flow-1' }) } });
        if (!f.blocks.some((b) => (b as { id: string }).id === 'busP')) {
          for (const id of ['ssa', 'ssb', 'busP', 'busV']) f.blocks.push({ id, block_definition_id: 'builtin.strip_switcher', properties: {} });
          for (const id of ['whep_pgm', 'whep_prv', 'whep_strip_a', 'whep_strip_b']) f.blocks.push({ id, block_definition_id: 'builtin.whep_output', properties: {} });
        }
        if (this.meterFlows.has(g.flowId) && !f.blocks.some((b) => (b as { id: string }).id === 'meter_pgm')) {
          for (const id of ['meter_pgm', 'meter_prv']) f.blocks.push({ id, block_definition_id: 'builtin.meter', properties: { interval: 50 } });
        }
        flows.set(g.flowId, f);
      }
      return send(200, { flows: [...flows.values()] });
    }
    const strip = /^\/api\/flows\/[^/]+\/blocks\/(ssa|ssb|busP|busV)\/(properties|strip-layout)$/.exec(path);
    if (strip) {
      const block = strip[1]!;
      if (strip[2] === 'strip-layout') return send(200, { width: 1920, height: 270, columns: 4, rows: 1, tiles: [0, 1, 2, 3].map((i) => ({ input: i, x: i * 480, y: 0, width: 480, height: 270 })) });
      if (req.method === 'PATCH') {
        let text = '';
        for await (const chunk of req) text += chunk;
        const input = (JSON.parse(text) as { properties?: { program?: number } }).properties?.program;
        const bus = block.startsWith('bus');
        if (bus && this.failBus?.bus === block) {
          const { status } = this.failBus;
          this.failBus = null;
          return send(status, { error: 'refused' });
        }
        if (typeof input === 'number') {
          (bus ? this.busCalls : this.mixerCalls).push(`${block} cut ${input}`);
          this.program.set(block, input);
        }
      }
      // A bus starts as the flow is built: busP on group a (0), busV on group b (1).
      return send(200, { block_id: block, properties: { program: this.program.get(block) ?? (block === 'busV' ? 1 : 0) } });
    }
    const g = this.find(path);
    if (!g) return send(404, { error: 'no such group' });
    if (req.method === 'GET' && path.endsWith('/state')) return send(200, this.state(g));
    if (req.method === 'POST' && path.endsWith('/command')) {
      let text = '';
      for await (const chunk of req) text += chunk;
      const cmd = JSON.parse(text) as Record<string, unknown>;
      // `audio` (ADR-0015, not final) is kept apart, so the tests of the transport commands read as they did.
      (cmd['cmd'] === 'audio' ? this.audioCommands : this.commands).push(cmd);
      const refused = this.apply(g, cmd);
      return refused ? send(refused.status, { error: refused.error, message: refused.message }) : send(200, this.state(g));
    }
    return send(200, { group: g.name, flow_id: g.flowId });
  }

  /** Where the cursor is now: it moves at the item's speed while playing (clip time runs at 1/timeScale), and stops at the out. */
  private cursorOf(g: Group): bigint {
    if (!g.current || !g.playing) return g.cursor;
    const moved = BigInt(Math.round(((Date.now() - g.since) / this.timeScale) * g.current.speed * 1e6));
    const at = g.cursor + moved;
    const out = BigInt(g.current.out);
    return at > out ? out : at;
  }

  private state(g: Group) {
    const t = (ns: bigint | string) => ({ t: String(ns) });
    return {
      ready: 'ready',
      time_domain: 'tai',
      range: { start: t('1'), live_edge: t(this.liveEdge) },
      // The angle shows the source of the last cue, else its placeholder: the first camera.
      angles: [{ block: /-([ab])$/.test(g.name) ? `clip${/-([ab])$/.exec(g.name)![1]!.toUpperCase()}` : 'cam1', source: g.current?.source ?? g.lastSource ?? 'tams+https://gw.test/flows/cam-flow-1', pending_source: this.pendingStates > 0 && this.pendingStates-- > 0 ? 'tams+https://gw.test/flows/next' : null }],
      // `motion` is null until there is media. The cue is {in, out, end_action} with `in` and `out` as instants {t}, as Strom gives them.
      motion: g.current
        ? { speed: g.playing ? g.current.speed : 0, live: false, cursor: { at: t(this.cursorOf(g)) }, cue: { in: t(g.current.in), out: t(g.current.out), end_action: g.current.end_action }, ramp: null }
        : g.live ? { speed: 1, live: true, cursor: { at: t(g.cursor) }, cue: null, ramp: null }
          : (g as { behind?: boolean }).behind ? { speed: 1, live: false, cursor: { at: t(g.cursor) }, cue: null, ramp: null }
            : g.parked ? { speed: 0, live: false, cursor: { at: t(g.cursor) }, cue: null, ramp: null } : null,
      queue: { clip_ref: g.current?.client_ref ?? null, waiting: g.queue.length },
    };
  }

  // ---- commands ----

  private item(cmd: Record<string, unknown>, speed: number): Item | { status: number; error: string; message: string } {
    const t = (v: unknown) => ((v as { t?: unknown } | undefined)?.t);
    const inT = t(cmd['in']);
    const outT = t(cmd['out']);
    if (typeof cmd['source'] !== 'string' || typeof inT !== 'string' || typeof outT !== 'string') return { status: 400, error: 'invalid', message: 'source, in.t and out.t are required' };
    if (BigInt(outT) <= BigInt(inT)) return { status: 400, error: 'invalid', message: 'out is not after in' };
    return { source: cmd['source'], in: inT, out: outT, speed, end_action: String(cmd['end_action'] ?? 'freeze'), client_ref: String(cmd['client_ref'] ?? '') };
  }

  private apply(g: Group, cmd: Record<string, unknown>): { status: number; error: string; message: string } | null {
    switch (cmd['cmd']) {
      case 'cue': {
        const it = this.item(cmd, 1);
        if ('status' in it) return it;
        this.halt(g);
        g.current = it;
        g.lastSource = it.source;
        g.cursor = BigInt(it.in); // parked paused on `in`
        g.live = false;
        g.queue = []; // a new cue replaces the old and the queue behind it (a choice of this mock)
        return null;
      }
      case 'play': {
        if (!g.current) return { status: 409, error: 'conflict', message: 'nothing is cued' };
        g.current.speed = typeof cmd['speed'] === 'number' ? cmd['speed'] : 1;
        this.pendingAtPlay = this.pendingStates;
        this.start(g);
        return null;
      }
      case 'cue_next': {
        if (!g.current) return { status: 409, error: 'conflict', message: 'nothing to queue behind' };
        const it = this.item(cmd, typeof cmd['speed'] === 'number' ? cmd['speed'] : 1);
        if ('status' in it) return it;
        g.queue.push(it);
        return null;
      }
      case 'clear_queue':
        g.queue = [];
        return null;
      case 'seek': { // move the cursor; the cue and the queue stay
        const to = (cmd['to'] as { t?: unknown } | undefined)?.t;
        if (typeof to !== 'string') return { status: 400, error: 'invalid', message: 'to.t is required' };
        g.cursor = BigInt(to);
        return null;
      }
      case 'source': // another source for the angle: the cue, the cursor and the play state stay
        return typeof cmd['source'] === 'string' ? null : { status: 400, error: 'invalid', message: 'source is required' };
      case 'pause': // speed 0 where the cursor is: the cue, the position and the queue stay
        this.halt(g);
        return null;
      case 'live': // goes live and drops the cue and the queue
        this.halt(g);
        g.current = null;
        g.queue = [];
        g.live = true;
        // Strom's `live` event, with the command's own ref (not part of `happened`: it is not a clip's event).
        for (const sock of g.sockets) if (sock.readyState === 1) sock.send(JSON.stringify({ type: 'event', event: 'live', cause: 'live', client_ref: 'op-1', event_seq: ++g.seq }));
        return null;
      case 'uncue': // drops the cue and keeps the queue, as Strom does today
        this.halt(g);
        g.current = null;
        return null;
      case 'audio': // ADR-0015, not final: recorded in `commands`, nothing else is simulated
        return typeof cmd['on'] === 'boolean' ? null : { status: 400, error: 'invalid', message: 'on is required' };
      case 'follow': // the cameras group takes the clip group's playhead (recorded: nothing else is simulated)
      case 'unfollow':
        return null;
      default:
        return { status: 400, error: 'invalid', message: `unknown cmd ${String(cmd['cmd'])}` };
    }
  }

  private halt(g: Group): void {
    g.cursor = this.cursorOf(g);
    if (g.timer) clearTimeout(g.timer);
    g.timer = undefined;
    g.playing = false;
  }

  /** Play the current item and, when it ends, the next one with no gap. */
  private start(g: Group): void {
    const it = g.current!;
    if (this.failSource && it.source === this.failSource) {
      g.playing = false;
      this.emit(g, 'source_failed', it.client_ref);
      return;
    }
    // From the cursor; a player parked at its out starts the item again from `in`.
    if (g.cursor >= BigInt(it.out) || g.cursor < BigInt(it.in)) g.cursor = BigInt(it.in);
    g.playing = true;
    g.since = Date.now();
    this.emit(g, 'item_started', it.client_ref);
    const clipMs = Number((BigInt(it.out) - g.cursor) / MS);
    g.timer = setTimeout(() => {
      this.emit(g, 'ended', it.client_ref);
      const next = g.queue.shift();
      if (next) {
        g.current = next;
        g.cursor = BigInt(next.in);
        this.start(g);
      } else {
        g.cursor = BigInt(it.out);
        g.playing = false; // freeze on the last frame: nothing plays, nothing is queued
        if (!this.holdAtEnd) g.current = null;
      }
    }, Math.max(1, (clipMs / it.speed) * this.timeScale));
  }

  private emit(g: Group, event: 'item_started' | 'ended' | 'source_failed', ref: string): void {
    this.happened.push(`${event}:${ref}`);
    if (this.dropEvents) return;
    const msg = JSON.stringify({ type: 'event', event_seq: ++g.seq, event, cause: event === 'ended' ? 'cue_end' : 'cue_end', client_ref: ref, ...(event === 'item_started' ? { waiting: g.queue.length } : {}) });
    for (const s of g.sockets) if (s.readyState === 1) s.send(msg);
  }
}
