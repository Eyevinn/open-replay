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
  /** The audio fields of the `cue` or `cue_next`, as sent. */
  audio?: Record<string, unknown>;
  /** Queued behind an item on another source and prepared early (`prepareEarly`). */
  prepared?: boolean;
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
  /** Made by a flow created through the API: once it has media it shows a parked `motion`, as Strom's does, and not null. */
  fromFlow?: boolean;
  /** The group has no media before this time (ms since the epoch). */
  readyAt?: number;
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
  /**
   * Like Strom: a clip queued behind one on another source is prepared early, and when the queue is cleared that lane is dropped, which
   * Strom reports as `source_failed` with `error: "its clip left the queue"` (not a failure of the source).
   */
  prepareEarly?: boolean;
  /** The `exposed_properties` its `builtin.strip_switcher` definition lists; the current ones when absent. Give an older list to play an old Strom. */
  switcherProperties?: string[];
  /** The `exposed_properties` its `builtin.media_player` definition lists (#182). Absent: it answers 404, as a Strom from before the offline clip list does. */
  mediaPlayerProperties?: string[];
  /** The bytes of the file a recorder writes when its flow stops (default `MP4-BYTES`). */
  recordedBytes?: Buffer;
  /** Answer `GET /api/blocks/builtin.media_player` with this status and an error body instead (a 500, to test a definition that cannot be read). */
  mediaPlayerStatus?: number;
  /** The `exposed_properties` its `builtin.recorder` definition lists (#247). Absent: it answers 404, and exports write the file as before. */
  recorderProperties?: string[];
  /** Answer `GET /api/blocks/builtin.recorder` with this status and an error body instead. */
  recorderStatus?: number;
  /** The `exposed_properties` its `builtin.tams_output` definition lists (#303). Absent: it answers 404. */
  tamsOutputProperties?: string[];
  /** Answer `GET /api/blocks/builtin.tams_output` with this status and an error body instead. */
  tamsOutputStatus?: number;
  /** Answer the start of a flow with a 500 and Strom's `{ error, details }` body (a body of any other shape is sent as is). */
  failStart?: { error?: string; details?: string } | string;
  /** Act like a Strom from before a clip's own `source`: starting a flow whose `clips` property has an item with `source` is refused with a 400 and serde's "unknown field" text in `details`. */
  refuseClipSource?: boolean;
  /** Act like a Strom given clips of mixed picture sizes: after the start of an offline player (`pacing: 'offline'`) without `layout_changes` it sends a `PipelineError` that names `layout_changes`. */
  sizeRefusal?: boolean;
  /** Groups of flows created through the API have no media for this many ms (`Infinity`: never). Until then the state reads `time_domain: 'unknown'`, `motion: null`, and a command is refused with 409 `conflict` (#220). */
  groupReadyAfterMs?: number;
  /** Refuse every `cue` with this status and Strom's `{ error, details }` body. */
  refuseCue?: { status: number; error: string; details: string };
  /** Act like a Strom without channel selection: an `audio` command with any field besides `cmd` and `on` is refused with a 400 `invalid`, as Strom's replay commands reject unknown fields. */
  refuseAudioTracks?: boolean;
}

const MS = 1_000_000n;

/** The properties of `builtin.strip_switcher` a current Strom lists, and those of the build before the two-bus switcher. */
export const CURRENT_SWITCHER_PROPERTIES = ['num_inputs', 'strip_inputs', 'strip_sets', 'buses', 'audio', 'columns', 'tile_width', 'tile_height', 'strip_framerate', 'pgm_resolution', 'pgm_framerate', 'latency', 'program', 'preview'];
export const OLD_SWITCHER_PROPERTIES = ['num_inputs', 'strip_inputs', 'columns', 'tile_width', 'tile_height', 'strip_framerate', 'pgm_resolution', 'pgm_framerate', 'latency', 'program'];

/** What Strom's `GET /api/blocks/builtin.strip_switcher` answers: `{ block: { id, exposed_properties: [{ name }] } }`. */
export const switcherDefinition = (names: string[] = CURRENT_SWITCHER_PROPERTIES) => ({ block: { id: 'builtin.strip_switcher', name: 'Strip Switcher', exposed_properties: names.map((name) => ({ name, label: name })) } });

/** What Strom's `GET /api/blocks/builtin.media_player` answers; `clips` is there once Strom renders a clip list offline. */
export const mediaPlayerDefinition = (names: string[]) => ({ block: { id: 'builtin.media_player', name: 'Media Player', exposed_properties: names.map((name) => ({ name, label: name })) } });

/** What Strom's `GET /api/blocks/builtin.recorder` answers; `compact_mp4` is there once Strom can write a compact MP4. */
export const recorderDefinition = (names: string[]) => ({ block: { id: 'builtin.recorder', name: 'Recorder', exposed_properties: names.map((name) => ({ name, label: name })) } });

/** What Strom's `GET /api/blocks/builtin.tams_output` answers; `offline` is there once Strom can write a file faster than real time. */
export const tamsOutputDefinition = (names: string[]) => ({ block: { id: 'builtin.tams_output', name: 'TAMS Output', exposed_properties: names.map((name) => ({ name, label: name })) } });

export class MockStrom {
  /** `false` plays a Strom built without Chromium: it has no `cefsrc` element. */
  chromium = true;
  /** The bodies of the DSK toggles, in order, with the block they went to. */
  readonly dskCalls: { flowId: string; block: string; dsk: number; enabled: boolean }[] = [];
  readonly commands: Record<string, unknown>[] = [];
  /** The same commands as `<group> <cmd>`, to tell which group each went to. */
  readonly commandTargets: string[] = [];
  /** The `audio` commands, in order. */
  readonly audioCommands: Record<string, unknown>[] = [];
  /** The `audio` commands that were accepted, in order (`audioCommands` also holds the refused ones). */
  readonly audioAccepted: Record<string, unknown>[] = [];
  private readonly refuseAudioTracks: boolean;
  /** `item_started` and `ended` as they happened, in order, whether or not they were sent. */
  readonly happened: string[] = [];
  /** The cuts of the one switcher `sw` it saw, as `program <input>` or `preview <input>`, in order (one entry per property, so a Take is two). */
  readonly mixerCalls: string[] = [];
  /** The bodies (`properties`) of the PATCHes of `sw`, one per call, in order: a Take is ONE entry. */
  readonly swPatches: Record<string, unknown>[] = [];
  /** The strip layouts asked for, counted. */
  swGets = 0;
  /** What the flow list reports as `gst_state`; set to `Paused` to see a flow that is not playing. */
  flowState = 'Playing';
  /** Every request, as `METHOD path`, in order. */
  readonly requests: string[] = [];
  /** A flow's own `gst_state`, which wins over `flowState`. */
  readonly flowStates = new Map<string, string>();
  /** The flows `POST /api/flows` created, as `flow-<n>`. */
  private created = 0;
  private readonly flowBodies = new Map<string, Record<string, any>>();
  /** The `num_inputs` the flow list reports for `sw`: with one camera per group, 2*1+2. */
  swInputs = 4;
  /** Give each group a second camera (`cam<side>2`, playing `cam-flow-2`). The switcher then has 6 inputs: set `swInputs`. */
  secondCamera = false;
  /** Refuse the next PATCH of `sw` (a status code), once. */
  failSw: { status: number } | null = null;
  /** Never answer the next PATCH of `sw` this many times (a hung Strom), then answer again. */
  hangSw = 0;
  /** What `sw` has: with one camera per group, inputs 0 (camera a), 1 (camera b), 2 (clip a), 3 (clip b). A switcher starts on program 0, preview 1, strip set 0. */
  readonly sw: { program: number; preview: number; strip_set: number } = { program: 0, preview: 1, strip_set: 0 };
  dropEvents: boolean;
  private readonly timeScale: number;
  /** A source switch in progress: how many state reads still report `pending_source`. */
  pendingStates = 0;
  /** State reads that still show the old picture (`on_air.at` not at the cue's `in`), with no `pending_source`: a cue on the source the angle already shows. */
  onAirStaleReads = 0;
  /** `on_air` never reaches the cue's `in`: no frame is found. */
  onAirNever = false;
  /** One entry per state read, first read first: whether `pending_source` is set and whether `on_air` is still the old picture. Used up before `pendingStates` and `onAirStaleReads` apply. */
  stateScript: { pending: boolean; stale: boolean }[] = [];
  /** How many state reads were answered, for a test that wants to see the wait read more than once. */
  stateReads = 0;
  /** `stateReads` at each cut of `program`, to see a cut come after the wait. */
  readonly stateReadsAtCut: number[] = [];
  /** How many of those were still left when `play` arrived. */
  pendingAtPlay: number | null = null;
  private readonly features: string[];
  private readonly holdAtEnd: boolean;
  private readonly failSource: string | undefined;
  private readonly prepareEarly: boolean;
  private readonly switcherProperties: string[];
  private readonly mediaPlayerProperties: string[] | undefined;
  private readonly recordedBytes: Buffer | undefined;
  private readonly mediaPlayerStatus: number | undefined;
  private readonly recorderProperties: string[] | undefined;
  private readonly recorderStatus: number | undefined;
  private readonly tamsOutputProperties: string[] | undefined;
  private readonly tamsOutputStatus: number | undefined;
  /** The end of the recording, which every group reports as `range.live_edge`. */
  liveEdge = '1800000100000000000';
  private readonly groups = new Map<string, Group>();
  private server?: Server;
  private wss?: WebSocketServer;
  /** The sockets open on `/api/ws`, and the `authorization` header each connect carried, in order. */
  readonly eventSockets = new Set<WebSocket>();
  readonly eventAuth: string[] = [];
  /** The flows `/api/flows` lists with a `meter_pgm` block, as a replay flow built since ADR-0018 has. */
  readonly meterFlows = new Set<string>();
  /** How many track meters per screen those flows have, as a flow in track mode does (#271). */
  meterTracks = 0;

  /** Every `GET /api/flows/{id}/replay-still/{source}` it got, in order. */
  readonly stillRequests: { flow: string; source: string; t: string }[] = [];
  /** What the next stills answer, one entry each, first first: `error` is the code in the body. Once used up, a still is a JPEG. */
  stillScript: { status: number; error?: string }[] = [];
  /** A still takes this long to answer, so a second request can be seen arriving while one is being made. */
  stillDelayMs = 0;
  /** The most stills in flight at once. */
  stillMaxActive = 0;
  private stillActive = 0;
  /** Bytes of the JPEG a still answers: not valid UTF-8, to show an image is carried as it is. */
  static stillBytes(source: string, t: string): Buffer {
    return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x80, 0x81]), Buffer.from(`still:${source}:${t}`), Buffer.from([0xfe, 0xff, 0xd9])]);
  }

  private readonly failStart: MockOptions['failStart'];
  private readonly refuseClipSource: boolean;
  private readonly sizeRefusal: boolean;
  /** The bodies `POST /api/flows` was given, in order. */
  readonly createdFlows: Record<string, any>[] = [];
  /** Strom's media folder: path relative to its root to the file's bytes. A stop of a flow with a `builtin.recorder` writes its file here. */
  readonly media = new Map<string, Buffer>();
  /** Folders of the media folder that exist on their own (they stay when their last file is deleted, as in Strom). */
  readonly mediaDirs = new Set<string>();
  /** Paths whose deletion Strom refuses with a 500, to test a cleanup that fails. */
  readonly failDelete = new Set<string>();
  /** Strom's URL downloads, oldest first, in the shape of `MediaDownloadJob` (`state`: downloading, done, failed, cancelled). */
  readonly downloads: { job_id: string; url: string; directory: string; filename: string; path: string; bytes: number; total?: number; state: string; error?: string }[] = [];
  /** Every body `POST /api/media/download` got, as sent (the URL is the whole signed URL). */
  readonly downloadRequests: Record<string, any>[] = [];
  /** Refuse `POST /api/media/download` with this status and `{ error }` (a private address 403, a limit 413). */
  refuseDownload: { status: number; error: string } | undefined;
  /** Hold the answer to `POST /api/media/download` until this resolves. The download is recorded and runs meanwhile. */
  holdDownloadAnswer: Promise<void> | undefined;
  /** Keep every download in `downloading` for this many ms before its bytes are written (a slow download). */
  downloadDelayMs = 0;
  /** Strom's `download_max_bytes` as `GET /api/media/downloads` reports it (PR #1621; the default there is 2 GiB). */
  downloadMaxBytes = 2 * 1024 ** 3;
  /**
   * Plays a platform proxy in front of the file's address: a download ends `done` at once with a small HTML sign-in page as its body, and the
   * address is never fetched (Strom followed the proxy's 302 to the sign-in page, which answered 200).
   */
  proxySignInPage = false;
  /** Report this many bytes for a finished download instead of what was fetched (a truncated or padded file). */
  reportBytes: number | undefined;
  private downloadCount = 0;
  /** A file in the media folder, with its folders. */
  putMedia(path: string, bytes: Buffer = Buffer.from('MP4-BYTES')): void {
    this.media.set(path, bytes);
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) this.mediaDirs.add(parts.slice(0, i).join('/'));
  }
  private mediaDirExists(dir: string): boolean {
    return this.mediaDirs.has(dir) || [...this.media.keys()].some((p) => p.startsWith(`${dir}/`));
  }
  /** Make a flow's stop write no file, as a recorder that never got a frame does. */
  writeNoFile = false;


  constructor(opts: MockOptions = {}) {
    this.failStart = opts.failStart;
    this.refuseClipSource = opts.refuseClipSource === true;
    this.sizeRefusal = opts.sizeRefusal === true;
    this.refuseAudioTracks = opts.refuseAudioTracks === true;
    this.timeScale = opts.timeScale ?? 0.02;
    this.dropEvents = opts.dropEvents ?? false;
    this.features = opts.features ?? ['source_switch', 'cue_next'];
    this.holdAtEnd = opts.holdAtEnd ?? true;
    this.failSource = opts.failSource;
    this.prepareEarly = opts.prepareEarly === true;
    this.switcherProperties = opts.switcherProperties ?? CURRENT_SWITCHER_PROPERTIES;
    this.mediaPlayerProperties = opts.mediaPlayerProperties;
    this.recordedBytes = opts.recordedBytes;
    this.mediaPlayerStatus = opts.mediaPlayerStatus;
    this.recorderProperties = opts.recorderProperties;
    this.recorderStatus = opts.recorderStatus;
    this.tamsOutputProperties = opts.tamsOutputProperties;
    this.tamsOutputStatus = opts.tamsOutputStatus;
    this.groupReadyAfterMs = opts.groupReadyAfterMs;
    this.refuseCue = opts.refuseCue;
  }

  private readonly groupReadyAfterMs: number | undefined;
  private readonly refuseCue: MockOptions['refuseCue'];

  private ready(g: Group): boolean {
    return g.readyAt === undefined || Date.now() >= g.readyAt;
  }

  addGroup(flowId: string, name: string): void {
    this.groups.set(`${flowId}/${name}`, { flowId, name, current: null, playing: false, cursor: 0n, since: 0, live: false, queue: [], seq: 0, sockets: new Set() });
  }

  /** Take a flow away, as a stop through the proxy or a Strom restart does. */
  removeFlow(flowId: string): void {
    for (const [k, g] of this.groups) {
      if (g.flowId !== flowId) continue;
      if (g.timer) clearTimeout(g.timer);
      for (const s of g.sockets) s.terminate();
      this.groups.delete(k);
    }
    this.flowStates.delete(flowId);
  }

  async listen(port = 0): Promise<string> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      const pathname = new URL(req.url ?? '/', 'http://x').pathname;
      // A Strom whose sockets are down (`dropSockets`) refuses them, as one that is restarting does; its REST still answers.
      if (this.socketsDown) { this.refused++; return socket.destroy(); }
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

  /** The size refusal of an offline player, as a flow error once the player thread has looked at the clips (waits for a listener). */
  private async sendSizeRefusal(flowId: string): Promise<void> {
    for (let i = 0; i < 200 && this.eventSockets.size === 0; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 20));
    this.sendEvent({ type: 'PipelineError', data: { flow_id: flowId, error: 'clips differ in picture size; set layout_changes to render them' } });
  }

  /** The end of an offline write of a TAMS Output block (`TamsWriteFinished`), `complete` or `failed` with a reason. */
  sendTamsWriteFinished(flowId: string, result: 'complete' | 'failed' = 'complete', o: { blockId?: string; reason?: string } = {}): void {
    this.sendEvent({ type: 'TamsWriteFinished', data: { flow_id: flowId, block_id: o.blockId ?? 'imp_out', tams_source_id: 'source', tams_flow_id: 'flow', result, ...(o.reason ? { reason: o.reason } : {}) } });
  }

  /** Strom's end of stream for a flow: `PipelineEos`, which an offline export waits for. */
  sendPipelineEos(flowId: string): void {
    this.sendEvent({ type: 'PipelineEos', data: { flow_id: flowId } });
  }

  /** Whether the sockets are refused (`dropSockets` until `restoreSockets`). */
  private socketsDown = false;
  /** How many WebSocket connects were refused while the sockets were down. */
  refused = 0;

  /** Drop every WebSocket, the event stream's and each group's, and refuse new ones until `restoreSockets`: what a Strom that restarts does. REST goes on answering. */
  dropSockets(): void {
    this.socketsDown = true;
    for (const s of this.eventSockets) s.terminate();
    for (const g of this.groups.values()) for (const s of g.sockets) s.terminate();
  }

  /** Accept WebSockets again. Clients that reconnect get a new `state` at once. */
  restoreSockets(): void {
    this.socketsDown = false;
  }

  /** Send the group's state on its sockets now (Strom sends it every 50 to 1000 ms; the mock only on connect and when asked). `group`: the replay group's name, e.g. `studio-g1`. */
  pushState(group: string): void {
    for (const g of this.groups.values()) if (g.name === group) for (const s of g.sockets) s.send(JSON.stringify({ type: 'state', ...this.state(g) }));
  }

  /** What `on_air.behind_live_ms` reports in a group's state, in ms; absent until set (the mock's `on_air` has only `at`). */
  behindLiveMs: number | undefined;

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
    this.requests.push(`${req.method} ${path}`);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/api/replay') return send(200, { api_version: 2, features: this.features, groups: [...this.groups.values()].map((g) => ({ flow_id: g.flowId, group: g.name })) });
    if (path === '/api/elements/cefsrc') return this.chromium ? send(200, { element: { name: 'cefsrc', properties: [] } }) : send(404, { error: "Element 'cefsrc' not found" });
    const dsk = /^\/api\/flows\/([^/]+)\/blocks\/([^/]+)\/dsk$/.exec(path);
    if (dsk && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text) as { dsk: number; enabled: boolean };
      this.dskCalls.push({ flowId: dsk[1]!, block: dsk[2]!, ...body });
      return send(200, { message: 'ok', ...body });
    }
    if (path === '/api/blocks/builtin.media_player') {
      if (this.mediaPlayerStatus !== undefined) return send(this.mediaPlayerStatus, { error: 'mock failure' });
      return this.mediaPlayerProperties ? send(200, mediaPlayerDefinition(this.mediaPlayerProperties)) : send(404, { error: 'Block not found' });
    }
    if (path === '/api/blocks/builtin.recorder') {
      if (this.recorderStatus !== undefined) return send(this.recorderStatus, { error: 'mock failure' });
      return this.recorderProperties ? send(200, recorderDefinition(this.recorderProperties)) : send(404, { error: 'Block not found' });
    }
    if (path === '/api/blocks/builtin.tams_output') {
      if (this.tamsOutputStatus !== undefined) return send(this.tamsOutputStatus, { error: 'mock failure' });
      return this.tamsOutputProperties ? send(200, tamsOutputDefinition(this.tamsOutputProperties)) : send(404, { error: 'Block not found' });
    }
    if (path === '/api/blocks/builtin.strip_switcher') return send(200, switcherDefinition(this.switcherProperties));
    if (path === '/api/flows' && req.method !== 'POST') {
      const flows = new Map<string, { id: string; gst_state: string; blocks: unknown[] }>();
      for (const g of this.groups.values()) {
        const f = flows.get(g.flowId) ?? { id: g.flowId, gst_state: this.flowStates.get(g.flowId) ?? this.flowState, blocks: [] as unknown[] };
        // A flow is one flow with two groups (ADR-0019): group `studio-x` is a, `studio-x-prv` is b, and each has `-a` appended for its clip player.
        const clip = /-a$/.test(g.name);
        const side = /-prv(-a)?$/.test(g.name) ? 'b' : 'a';
        f.blocks.push({ id: clip ? `clip${side}` : `cam${side}1`, block_definition_id: 'builtin.media_player', properties: { group: g.name, mode: 'timeline', ...(clip ? {} : { source: 'tams+https://gw.test/flows/cam-flow-1' }) } });
        if (!clip && this.secondCamera) f.blocks.push({ id: `cam${side}2`, block_definition_id: 'builtin.media_player', properties: { group: g.name, mode: 'timeline', source: 'tams+https://gw.test/flows/cam-flow-2' } });
        if (!f.blocks.some((b) => (b as { id: string }).id === 'sw')) {
          f.blocks.push({ id: 'sw', block_definition_id: 'builtin.strip_switcher', properties: { buses: 2, strip_sets: 2, strip_inputs: 1, num_inputs: this.swInputs } });
          f.blocks.push({ id: 'enc_strip', block_definition_id: 'builtin.videoenc', properties: {} });
          for (const id of ['whep_pgm', 'whep_prv', 'whep_strip']) f.blocks.push({ id, block_definition_id: 'builtin.whep_output', properties: {} });
        }
        if (this.meterFlows.has(g.flowId) && !f.blocks.some((b) => (b as { id: string }).id === 'meter_pgm')) {
          const tracks = Array.from({ length: this.meterTracks }, (_, k) => [`meter_pgm_${k}`, `meter_prv_${k}`]).flat();
          for (const id of ['meter_pgm', 'meter_prv', ...tracks]) f.blocks.push({ id, block_definition_id: 'builtin.meter', properties: { interval: 50 } });
        }
        // The graphics blocks of a flow created through the API are listed as they were sent.
        for (const b of (this.flowBodies.get(g.flowId)?.['blocks'] ?? []) as { id: string }[]) {
          if (b.id.startsWith('gfx') && !f.blocks.some((x) => (x as { id: string }).id === b.id)) f.blocks.push(b);
        }
        flows.set(g.flowId, f);
      }
      return send(200, { flows: [...flows.values()] });
    }
    // Flow life cycle: create (one group per block that has a `group`), start and stop answer 200, delete removes the flow.
    if (path === '/api/flows' && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) text += chunk;
      const id = `flow-${++this.created}`;
      this.createdFlows.push(JSON.parse(text) as Record<string, any>);
      this.flowBodies.set(id, JSON.parse(text) as Record<string, any>);
      for (const b of (JSON.parse(text) as { blocks?: { properties?: Record<string, unknown> }[] }).blocks ?? []) {
        const group = b.properties?.['group'];
        if (typeof group === 'string') {
          this.addGroup(id, group);
          const made = this.groups.get(`${id}/${group}`)!;
          made.fromFlow = true;
          if (this.groupReadyAfterMs !== undefined) made.readyAt = Date.now() + this.groupReadyAfterMs;
        }
      }
      return send(200, { flow: { id } });
    }
    if (path === '/api/media' && req.method === 'GET') {
      const dir = (new URL(req.url ?? '/', 'http://x').searchParams.get('path') ?? '').replace(/\/$/, '');
      if (dir !== '' && !this.mediaDirExists(dir)) return send(404, { error: 'Directory not found' });
      const inside = (p: string) => (dir === '' ? p : p.startsWith(`${dir}/`) ? p.slice(dir.length + 1) : null);
      const files = [...this.media].filter(([p]) => { const r = inside(p); return r !== null && !r.includes('/'); }).map(([p, b]) => ({ name: p.split('/').pop()!, path: p, is_directory: false, size: b.length, modified: 0, mime_type: 'video/mp4' }));
      const names = new Set<string>();
      for (const p of [...this.media.keys(), ...this.mediaDirs]) { const r = inside(p); if (r !== null && r !== '' && (r.includes('/') || this.mediaDirs.has(p))) names.add(r.split('/')[0]!); }
      const entries = [...names].map((n) => ({ name: n, path: dir === '' ? n : `${dir}/${n}`, is_directory: true, size: 0, modified: 0, mime_type: null })).concat(files as never[]);
      return send(200, { current_path: dir, entries });
    }
    if (path === '/api/media/directory' && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) text += chunk;
      const dir = (JSON.parse(text) as { path: string }).path.replace(/\/$/, '');
      if (this.mediaDirExists(dir)) return send(409, { error: 'Directory already exists' });
      // Like Strom: it makes one level only, and a path whose parent is missing is invalid.
      const parent = dir.split('/').slice(0, -1).join('/');
      if (parent !== '' && !this.mediaDirExists(parent)) return send(400, { error: 'Invalid path' });
      this.mediaDirs.add(dir);
      return send(200, { success: true });
    }
    if (path === '/api/media/download' && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text) as { url: string; path?: string; filename?: string; overwrite?: boolean; headers?: { name: string; value: string }[] };
      this.downloadRequests.push(body);
      if (this.refuseDownload) return send(this.refuseDownload.status, { error: this.refuseDownload.error });
      const dir = (body.path ?? '').replace(/\/$/, '');
      if (dir !== '' && !this.mediaDirExists(dir)) return send(404, { error: 'Target directory does not exist' });
      const filename = body.filename ?? decodeURIComponent(new URL(body.url).pathname.split('/').pop() ?? 'file');
      const target = dir === '' ? filename : `${dir}/${filename}`;
      if (this.media.has(target) && !body.overwrite) return send(409, { error: 'File already exists' });
      const job = { job_id: `dl-${++this.downloadCount}`, url: body.url.split('?')[0]!, directory: dir, filename, path: target, bytes: 0, state: 'downloading' } as MockStrom['downloads'][number];
      this.downloads.push(job);
      void (async () => {
        try {
          if (this.proxySignInPage) {
            const page = Buffer.from('<html><body>Sign in</body></html>');
            job.total = page.length;
            job.bytes = page.length;
            this.putMedia(target, page);
            job.state = 'done';
            return;
          }
          // Like Strom: the request's headers go with the first request.
          const got = await fetch(body.url, { redirect: 'manual', headers: Object.fromEntries((body.headers ?? []).map((h) => [h.name, h.value])) });
          if (this.downloadDelayMs > 0) await new Promise((r) => setTimeout(r, this.downloadDelayMs));
          if (job.state !== 'downloading') return;
          if (!got.ok) { job.state = 'failed'; job.error = `${job.url} answered ${got.status}`; return; }
          const bytes = Buffer.from(await got.arrayBuffer());
          if (job.state !== 'downloading') return;
          job.total = bytes.length;
          job.bytes = this.reportBytes ?? bytes.length;
          this.putMedia(target, bytes);
          job.state = 'done';
        } catch (err) {
          if (job.state === 'downloading') { job.state = 'failed'; job.error = err instanceof Error ? err.message : String(err); }
        }
      })();
      await this.holdDownloadAnswer;
      return send(202, job);
    }
    if (path === '/api/media/downloads' && req.method === 'GET') return send(200, { downloads: this.downloads, download_max_bytes: this.downloadMaxBytes });
    const cancelling = /^\/api\/media\/downloads\/([^/]+)$/.exec(path);
    if (cancelling && req.method === 'DELETE') {
      const job = this.downloads.find((d) => d.job_id === decodeURIComponent(cancelling[1]!));
      if (!job) return send(404, { error: 'No such download' });
      if (job.state !== 'downloading') return send(409, { error: 'The download has already ended' });
      job.state = 'cancelled';
      return send(200, { success: true });
    }
    const file = /^\/api\/media\/file\/(.+)$/.exec(path);
    if (file) {
      const key = decodeURIComponent(file[1]!);
      if (req.method === 'DELETE') {
        if (this.failDelete.has(key)) return send(500, { error: 'disk error' });
        this.media.delete(key);
        return send(200, {});
      }
      const bytes = this.media.get(key);
      if (!bytes) return send(404, { error: 'File not found' });
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': bytes.length });
      return void res.end(bytes);
    }
    const dirRoute = /^\/api\/media\/directory\/(.+)$/.exec(path);
    if (dirRoute && req.method === 'DELETE') {
      const key = decodeURIComponent(dirRoute[1]!);
      if (this.failDelete.has(key)) return send(500, { error: 'disk error' });
      if (!this.mediaDirExists(key)) return send(404, { error: 'Directory not found' });
      // Strom removes an empty directory only.
      if ([...this.media.keys()].some((p) => p.startsWith(`${key}/`)) || [...this.mediaDirs].some((d) => d.startsWith(`${key}/`))) return send(400, { error: 'Directory is not empty' });
      this.mediaDirs.delete(key);
      return send(200, {});
    }
    const still = /^\/api\/flows\/([^/]+)\/replay-still\/([^/]+)$/.exec(path);
    if (still && req.method === 'GET') {
      const flow = decodeURIComponent(still[1]!);
      const source = decodeURIComponent(still[2]!);
      const t = new URL(req.url ?? '/', 'http://x').searchParams.get('t') ?? '';
      this.stillRequests.push({ flow, source, t });
      if (![...this.groups.values()].some((g) => g.flowId === flow)) return send(404, { error: 'Flow not found' });
      this.stillActive++;
      this.stillMaxActive = Math.max(this.stillMaxActive, this.stillActive);
      try {
        if (this.stillDelayMs > 0) await new Promise((r) => setTimeout(r, this.stillDelayMs));
      } finally {
        this.stillActive--;
      }
      const scripted = this.stillScript.shift();
      if (scripted) return send(scripted.status, scripted.error ? { error: scripted.error, message: 'fixed message' } : {});
      const bytes = MockStrom.stillBytes(source, t);
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': bytes.length });
      return void res.end(bytes);
    }
    const life = /^\/api\/flows\/([^/]+)(\/start|\/stop)?$/.exec(path);
    if (life) {
      if (life[2] === '/stop' && !this.writeNoFile) {
        for (const b of (this.flowBodies.get(life[1]!)?.['blocks'] as { block_definition_id: string; properties: Record<string, string> }[] | undefined) ?? []) {
          if (b.block_definition_id === 'builtin.recorder') this.putMedia(`${b.properties['output_dir']}/${b.properties['filename_prefix']}_20261215_120000_00000.mp4`, this.recordedBytes);
        }
      }
      if (req.method === 'DELETE') this.removeFlow(life[1]!);
      if (life[2] === '/start' && this.failStart !== undefined) {
        if (typeof this.failStart === 'string') { res.writeHead(500, { 'content-type': 'text/plain' }); return void res.end(this.failStart); }
        return send(500, this.failStart);
      }
      if (life[2] === '/start') {
        const player = ((this.flowBodies.get(life[1]!)?.['blocks'] as { block_definition_id: string; properties: Record<string, any> }[] | undefined) ?? []).find((b) => b.block_definition_id === 'builtin.media_player')?.properties;
        if (this.refuseClipSource && typeof player?.['clips'] === 'string' && (JSON.parse(player['clips']) as Record<string, unknown>[]).some((c) => 'source' in c)) {
          return send(400, { error: 'Invalid flow', details: 'invalid clips: unknown field `source`, expected one of `in`, `out`, `speed`, `audio_tracks`' });
        }
        if (this.sizeRefusal && player?.['pacing'] === 'offline' && player['layout_changes'] !== true) void this.sendSizeRefusal(life[1]!);
      }
      return send(200, {});
    }
    const sw = /^\/api\/flows\/([^/]+)\/blocks\/sw\/(properties|strip-layout)$/.exec(path);
    if (sw) {
      if (sw[2] === 'strip-layout') { this.swGets++; return send(200, { width: 1920, height: 270, columns: 4, rows: 1, tiles: [0, 1, 2, 3].map((i) => ({ input: i, x: i * 480, y: 0, width: 480, height: 270 })) }); }
      if (req.method === 'PATCH') {
        let text = '';
        for await (const chunk of req) text += chunk;
        if (this.hangSw > 0) {
          this.hangSw--;
          return; // never answered: the caller's own timeout has to end the call
        }
        if (this.failSw) {
          const { status } = this.failSw;
          this.failSw = null;
          return send(status, { error: 'refused' });
        }
        const set = (JSON.parse(text) as { properties?: Record<string, unknown> }).properties ?? {};
        const rejected: Record<string, string> = {};
        this.swPatches.push(set);
        // In the order Strom applies them: program, preview, strip_set.
        // Strom answers `{block_id, properties, rejected}`: an unknown or non-live property is in `rejected` and the rest of the batch is applied.
        for (const k of Object.keys(set)) if (!['program', 'preview', 'strip_set'].includes(k)) rejected[k] = 'not a live property of this block';
        for (const k of ['program', 'preview', 'strip_set'] as const) {
          const v = set[k];
          if (typeof v !== 'number') continue;
          if (k !== 'strip_set') this.mixerCalls.push(`${k} ${v}`);
          if (k === 'program') this.stateReadsAtCut.push(this.stateReads);
          this.sw[k] = v;
          // Strom announces each property it applies on its event stream: `active_input` of the `selector` (program) and `selector_prv` (preview), and `strip_set` of the `strip_mixer`.
          this.sendEvent({ type: 'PropertyChanged', data: { flow_id: sw[1], element_id: k === 'program' ? 'sw:selector' : k === 'preview' ? 'sw:selector_prv' : 'sw:strip_mixer', property_name: k === 'strip_set' ? 'strip_set' : 'active_input', value: v } });
        }
        return send(200, { block_id: 'sw', properties: { ...this.sw }, rejected });
      }
      return send(200, { block_id: 'sw', properties: { ...this.sw }, rejected: {} });
    }
    const g = this.find(path);
    if (!g) return send(404, { error: 'no such group' });
    if (req.method === 'GET' && path.endsWith('/state')) return send(200, this.state(g));
    if (req.method === 'POST' && path.endsWith('/command')) {
      let text = '';
      for await (const chunk of req) text += chunk;
      const cmd = JSON.parse(text) as Record<string, unknown>;
      // `audio` (ADR-0018, not final) is kept apart, so the tests of the transport commands read as they did.
      (cmd['cmd'] === 'audio' ? this.audioCommands : this.commands).push(cmd);
      if (cmd['cmd'] !== 'audio') this.commandTargets.push(`${g.name} ${String(cmd['cmd'])}`);
      const refused = this.apply(g, cmd);
      return refused ? send(refused.status, { error: refused.error, details: refused.message }) : send(200, this.state(g));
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
    this.stateReads++;
    const step = this.stateScript.shift();
    let pending: boolean;
    let stale: boolean;
    if (step) {
      pending = step.pending;
      stale = step.stale;
    } else {
      pending = this.pendingStates > 0 && this.pendingStates-- > 0;
      stale = pending || this.onAirNever || (this.onAirStaleReads > 0 && this.onAirStaleReads-- > 0);
    }
    // `on_air.at` is the group time of the picture going out: the cursor once a frame is found for it, else the old (live) picture. `null` until a picture went out.
    const cursorNow = g.current ? this.cursorOf(g) : g.cursor;
    const onAir = g.current || g.parked || g.live ? { at: t(stale ? '5' : cursorNow), ...(this.behindLiveMs !== undefined ? { behind_live_ms: this.behindLiveMs, behind_live_estimate_ms: this.behindLiveMs } : {}) } : null;
    return {
      ready: 'ready',
      time_domain: this.ready(g) ? 'tai' : 'unknown',
      range: { start: t('1'), live_edge: t(this.liveEdge) },
      // The angle shows the source of the last cue, else its placeholder: the first camera.
      angles: [{ block: /-([ab])$/.test(g.name) ? `clip${/-([ab])$/.exec(g.name)![1]!.toUpperCase()}` : 'cam1', source: g.current?.source ?? g.lastSource ?? 'tams+https://gw.test/flows/cam-flow-1', pending_source: pending ? 'tams+https://gw.test/flows/next' : null }],
      on_air: onAir,
      // `motion` is null until there is media. The cue is {in, out, end_action} with `in` and `out` as instants {t}, as Strom gives them.
      motion: !this.ready(g) ? null : g.current
        ? { speed: g.playing ? g.current.speed : 0, live: false, cursor: { at: t(this.cursorOf(g)) }, cue: { in: t(g.current.in), out: t(g.current.out), end_action: g.current.end_action }, ramp: null }
        : g.live ? { speed: 1, live: true, cursor: { at: t(g.cursor) }, cue: null, ramp: null }
          : (g as { behind?: boolean }).behind ? { speed: 1, live: false, cursor: { at: t(g.cursor) }, cue: null, ramp: null }
            : g.parked || g.fromFlow ? { speed: 0, live: false, cursor: { at: t(g.cursor) }, cue: null, ramp: null } : null,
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

  /** Like Strom: an audio or video transition field is taken only where it belongs, and only by a Strom that reports its feature. */
  private refusedPlayerField(cmd: Record<string, unknown>, allowed: string[]): { status: number; error: string; message: string } | null {
    for (const k of ['audio_tracks', 'transition', 'fade_in_ms', 'fade_out_ms', 'video_transition', 'video_fade_in', 'video_fade_out']) {
      const feature = k === 'audio_tracks' ? 'clip_audio_tracks' : k.startsWith('video_') ? 'video_transitions' : 'audio_transitions';
      if (k in cmd && (!allowed.includes(k) || !this.features.includes(feature))) return { status: 400, error: 'invalid', message: `unknown field \`${k}\`` };
    }
    return null;
  }

  private apply(g: Group, cmd: Record<string, unknown>): { status: number; error: string; message: string } | null {
    if (!this.ready(g)) return { status: 409, error: 'conflict', message: 'the group has no media yet' };
    switch (cmd['cmd']) {
      case 'cue': {
        if (this.refuseCue) return { status: this.refuseCue.status, error: this.refuseCue.error, message: this.refuseCue.details };
        const refused = this.refusedPlayerField(cmd, ['audio_tracks', 'fade_in_ms', 'fade_out_ms', 'video_fade_in', 'video_fade_out']);
        if (refused) return refused;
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
        // Like Strom's: `play` keeps the cue and the cursor, and may change the cue's end action and name.
        if (typeof cmd['end_action'] === 'string') g.current.end_action = cmd['end_action'];
        if (typeof cmd['client_ref'] === 'string') g.current.client_ref = cmd['client_ref'];
        this.pendingAtPlay = this.pendingStates;
        const was = g.playing;
        if (was) this.halt(g); // the clock goes on from the cursor at the new speed
        this.start(g, !was);
        return null;
      }
      case 'cue_next': {
        if (!g.current) return { status: 409, error: 'conflict', message: 'nothing to queue behind' };
        const refused = this.refusedPlayerField(cmd, ['audio_tracks', 'transition', 'fade_out_ms', 'video_transition', 'video_fade_out']);
        if (refused) return refused;
        const it = this.item(cmd, typeof cmd['speed'] === 'number' ? cmd['speed'] : 1);
        if ('status' in it) return it;
        if (this.prepareEarly && it.source !== (g.queue[g.queue.length - 1] ?? g.current).source) it.prepared = true;
        if (cmd['replace'] === true) g.queue = [];
        g.queue.push(it);
        return null;
      }
      case 'clear_queue': {
        const dropped = g.queue.filter((q) => q.prepared);
        g.queue = [];
        for (const q of dropped) this.emit(g, 'source_failed', q.client_ref, 'its clip left the queue');
        return null;
      }
      case 'seek': { // move the cursor; the cue and the queue stay
        const to = (cmd['to'] as { t?: unknown } | undefined)?.t;
        if (typeof to !== 'string') return { status: 400, error: 'invalid', message: 'to.t is required' };
        g.cursor = BigInt(to);
        return null;
      }
      case 'source': // another source for the angle: the cue, the cursor and the play state stay
        if (typeof cmd['source'] !== 'string') return { status: 400, error: 'invalid', message: 'source is required' };
        g.lastSource = cmd['source'];
        if (g.current) g.current = { ...g.current, source: cmd['source'] };
        return null;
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
      case 'audio': // ADR-0018, not final: recorded in `commands`, nothing else is simulated
        if (this.refuseAudioTracks) {
          const extra = Object.keys(cmd).find((k) => k !== 'cmd' && k !== 'on');
          if (extra) return { status: 400, error: 'invalid', message: `unknown field \`${extra}\`` };
        }
        if (typeof cmd['on'] !== 'boolean') return { status: 400, error: 'invalid', message: 'on is required' };
        this.audioAccepted.push(cmd);
        return null;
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
  private start(g: Group, announce = true): void {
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
    if (announce) this.emit(g, 'item_started', it.client_ref);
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

  private emit(g: Group, event: 'item_started' | 'ended' | 'source_failed', ref: string, error?: string): void {
    this.happened.push(`${event}:${ref}`);
    if (this.dropEvents) return;
    const msg = JSON.stringify({ type: 'event', event_seq: ++g.seq, event, cause: event === 'ended' ? 'cue_end' : 'cue_end', client_ref: ref, ...(event === 'item_started' ? { waiting: g.queue.length } : {}), ...(error ? { error } : {}) });
    for (const s of g.sockets) if (s.readyState === 1) s.send(msg);
  }
}
