import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Connection, COMMANDS, type CommandContext, type CommandDef, type Outgoing } from '../lib/live-commands.js';
import { ReplayHub } from '../lib/replay-hub.js';
import { startReplayFlow } from '../routes/playback.js';
import { applyChanges, type ReplayView, type ServerMessage } from '../lib/replay-state.js';
import { runnersOf } from '../lib/runner-registry.js';
import { StromEvents } from '../lib/strom-events.js';
import { StromClient } from '../lib/strom.js';
import { CUE_WAIT } from '../lib/replay-link.js';
import type { TamsClient } from '../lib/tams.js';
import type { Services } from '../services.js';
import { buildServer } from '../server.js';
import { fakeDb, type FakeDb } from './fake-db.js';
import { MockStrom } from './mock-strom.js';
import { z } from 'zod';

const until = async (check: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A client of the socket: keeps every message, and the state a real client would hold (a snapshot, then the changes, which must come in order). */
class Client {
  readonly messages: any[] = [];
  state: ReplayView | null = null;
  /** `change` messages whose `seq` was not the one after the last message. */
  gaps = 0;
  private last: number | null = null;
  closed = false;
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const m = JSON.parse(data.toString());
      this.messages.push(m);
      if (m.type === 'snapshot') {
        this.state = m.state;
        this.last = m.seq;
      } else if (m.type === 'change') {
        if (this.last === null || m.seq !== this.last + 1) this.gaps++;
        this.last = m.seq;
        if (this.state) this.state = applyChanges(this.state, m.changes);
      }
    });
    ws.on('close', () => { this.closed = true; });
  }
  static open(url: string, headers: Record<string, string> = {}): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers });
      const c = new Client(ws);
      ws.once('open', () => resolve(c));
      ws.once('error', reject);
    });
  }
  /** Wait for a message after the first `from` ones that satisfies `pred`. */
  async waitFor(pred: (m: any) => boolean, from = 0, ms = 4000): Promise<any> {
    let found: any;
    await until(() => (found = this.messages.slice(from).find(pred)) !== undefined, ms);
    return found;
  }
  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }
  async command(message: Record<string, unknown>): Promise<any> {
    const from = this.messages.length;
    this.send(message);
    return this.waitFor((m) => (m.type === 'ack' || m.type === 'error') && m.seq === message['seq'], from);
  }
  close(): void {
    this.ws.terminate();
  }
}

interface Fixture {
  mock: MockStrom;
  app: Awaited<ReturnType<typeof buildServer>>;
  db: FakeDb;
  services: Services;
  events: StromEvents;
  url: string;
  stromUrl: string;
}
const fixtures: Fixture[] = [];
const clients: Client[] = [];

async function fixture(opts: { apiKey?: string; flows?: boolean; playlistMs?: number; timeScale?: number; failSource?: string } = {}): Promise<Fixture> {
  const mock = new MockStrom({ timeScale: opts.timeScale ?? 0.02, ...(opts.failSource ? { failSource: opts.failSource } : {}) });
  if (opts.flows !== false) for (const g of ['studio-g1', 'studio-g1-a', 'studio-g1-prv', 'studio-g1-prv-a']) mock.addGroup('f1', g);
  const stromUrl = await mock.listen();
  const strom = new StromClient({ url: stromUrl, key: undefined });
  const db = fakeDb();
  await db.docs.insert({ _id: 'g1', type: 'replay-set', onAir: 'a' } as never);
  const events = new StromEvents(strom, 40);
  const services: Services = { strom, stromEvents: events, tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient };
  const app = await buildServer({ apiKey: opts.apiKey, corsOrigin: undefined, logLevel: 'silent', hubTiming: { refreshMs: 20, retryMs: 50, socketRetryMs: 30, playlistMs: opts.playlistMs ?? 40 } }, db, services);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as { port: number }).port;
  const f = { mock, app, db, services, events, stromUrl, url: `ws://127.0.0.1:${port}/api/v1/replay-sets` };
  fixtures.push(f);
  return f;
}
async function connect(f: Fixture, id = 'g1', headers: Record<string, string> = {}): Promise<Client> {
  const c = await Client.open(`${f.url}/${id}/ws`, headers);
  clients.push(c);
  // The hub's own socket to Strom's events opens a moment after the first client: what is meant by "an open socket" starts when it is up.
  await until(() => f.events.up);
  return c;
}
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const f of fixtures.splice(0)) {
    await f.app.close();
    await f.mock.close();
  }
});

const first = async (c: Client) => (await c.waitFor((m) => m.type === 'snapshot')) as ServerMessage & { type: 'snapshot' };

describe('the snapshot', () => {
  it('a new client gets a snapshot equal to what GET /groups/:id/playback says, then changes with a seq that goes up by one', async () => {
    const f = await fixture();
    f.mock.setRest('studio-g1', '1800000000000000000', true);
    const c = await connect(f);
    const snap = await first(c);
    expect(c.messages[0]).toBe(snap);
    const pgm = (await f.app.inject('/api/v1/groups/g1/playback')).json();
    const prv = (await f.app.inject('/api/v1/groups/g1-prv/playback')).json();
    expect(snap.state).toMatchObject({ running: true, flowId: pgm.flowId, onAir: pgm.onAir, activeScreen: 'prv' });
    expect(snap.state.screens.pgm).toMatchObject({ side: pgm.side, input: pgm.mixer.program });
    expect(snap.state.screens.prv).toMatchObject({ side: prv.side, input: prv.mixer.program });
    expect(snap.state.screens.pgm.mode).toMatchObject({ state: 'live', speed: 1 });
    expect(snap.state.playlist).toBeNull();
    // Every message after the first is the next seq.
    await f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 1 } });
    await f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1-prv/playback/program', payload: { source: 1 } });
    await until(() => c.state?.screens.prv.input === 1 && c.state?.screens.pgm.input === 1);
    expect(c.gaps).toBe(0);
    const seqs = c.messages.map((m) => m.seq);
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0] + i));
  });

  it('answers a resync with the current snapshot, with the seq the last message had', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    await f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 1 } });
    const change = await c.waitFor((m) => m.type === 'change');
    c.send({ cmd: 'resync' });
    const snap = await c.waitFor((m) => m.type === 'snapshot' && m.seq === change.seq, 1);
    expect(snap.state).toEqual(c.state);
    expect(snap.state.screens.pgm.input).toBe(1);
  });

  it('says the replay is not running when it has no flow', async () => {
    const f = await fixture({ flows: false });
    const snap = await first(await connect(f));
    expect(snap.state).toMatchObject({ running: false, flowId: null });
    expect(snap.state.screens.pgm.input).toBeNull();
  });
});

describe('a change made elsewhere', () => {
  it('a cut by REST from another client is a change within 300 ms', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    const from = c.messages.length;
    const t0 = Date.now();
    const res = await f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 1 } });
    expect(res.statusCode).toBe(200);
    const change = await c.waitFor((m) => m.type === 'change' && m.changes.some((x: any) => x.path === 'screens.pgm.input'), from, 300);
    expect(Date.now() - t0).toBeLessThan(300);
    expect(change.changes).toContainEqual({ path: 'screens.pgm.input', value: 1 });
  });

  it('a Take is one change: the group on air and the screens\' sides move together', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    const res = await f.app.inject({ method: 'POST', url: '/api/v1/replay-sets/g1/take' });
    expect(res.json()).toEqual({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } });
    await until(() => c.state?.onAir === 'b');
    expect(c.state).toMatchObject({ onAir: 'b', screens: { pgm: { side: 'b', input: 0 }, prv: { side: 'a', input: 0 } } });
    // Program and preview are swapped in one call, so the two events reach the client as one change, never with a screen between.
    expect(c.messages.filter((m) => m.type === 'change')).toHaveLength(1);
  });

  it('a cut made straight in Strom (no call to this API) is seen through its event stream', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    // Strom's own state moves with its event (a read of the switcher, which the hub makes when its event socket first opens, must find the same).
    f.mock.sw.preview = 3;
    f.mock.sw.strip_set = 1;
    f.mock.sendEvent({ type: 'PropertyChanged', data: { flow_id: 'f1', element_id: 'sw:selector_prv', property_name: 'active_input', value: 3 } });
    await until(() => c.state?.screens.prv.input === 1); // input 3 is group b's clip player: local input 1 (N = 1)
    f.mock.sendEvent({ type: 'PropertyChanged', data: { flow_id: 'f1', element_id: 'sw:strip_mixer', property_name: 'strip_set', value: 1 } });
    await until(() => c.state?.stripSet === 1);
  });

  it('the mode goes at once, the time behind live no more than once a second', async () => {
    const f = await fixture();
    f.mock.setRest('studio-g1', '1800000000000000000', true);
    f.mock.behindLiveMs = 1500;
    const c = await connect(f);
    await first(c);
    expect(c.state?.screens.pgm.mode).toEqual({ state: 'live', speed: 1, behindLiveMs: 1500 });
    // Paused: at once, with the time behind live as it is then.
    f.mock.behindLiveMs = 2000;
    f.mock.setRest('studio-g1', '1799999990000000000', false);
    f.mock.pushState('studio-g1');
    await until(() => c.state?.screens.pgm.mode.state === 'paused', 1000);
    expect(c.state?.screens.pgm.mode).toEqual({ state: 'paused', speed: 0, behindLiveMs: 2000 });
    // The time alone changes: held back until a second has passed since it last went.
    f.mock.behindLiveMs = 2100;
    f.mock.pushState('studio-g1');
    await sleep(300);
    expect(c.state?.screens.pgm.mode.behindLiveMs).toBe(2000);
    await sleep(800);
    f.mock.pushState('studio-g1');
    await until(() => c.state?.screens.pgm.mode.behindLiveMs === 2100, 1000);
  });

  it('shows the playlist run that owns a clip player', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    const runner = { status: () => ({ state: 'running', entryId: 'e1', index: 0, total: 2 }) };
    runnersOf(f.services).set('g1/a', { runner, playlistId: 'p1', skipped: [], clipIds: new Set(), refresh: async () => undefined } as never);
    await until(() => c.state?.playlist !== null);
    expect(c.state?.playlist).toEqual({ playlistId: 'p1', state: 'running', entryId: 'e1', index: 0, total: 2 });
    runnersOf(f.services).delete('g1/a');
    await until(() => c.state?.playlist === null);
  });
});

describe('Strom going away and coming back', () => {
  it('after Strom drops its sockets and returns, every client gets a new snapshot that is true again', async () => {
    const f = await fixture();
    const a = await connect(f);
    const b = await connect(f);
    await first(a);
    await first(b);
    const seen = [a.messages.length, b.messages.length];
    f.mock.dropSockets();
    // While it is away the replay is not running (as far as is known).
    for (const [c, n] of [[a, seen[0]], [b, seen[1]]] as const) await c.waitFor((m) => m.type === 'snapshot' && m.state.running === false, n!);
    // A cut that happens while the link is down is not seen as an event: the snapshot after the return has it.
    f.mock.sw.program = 2;
    f.mock.restoreSockets();
    for (const [c, n] of [[a, seen[0]], [b, seen[1]]] as const) {
      const snap = await c.waitFor((m) => m.type === 'snapshot' && m.state.running === true, n!);
      expect(snap.state.screens.pgm.input).toBe(1);
    }
    // And it follows again: a cut after the return is a change, and the mode sockets were opened anew.
    await f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1-prv/playback/program', payload: { source: 1 } });
    await until(() => a.state?.screens.prv.input === 1 && b.state?.screens.prv.input === 1);
    expect(a.gaps + b.gaps).toBe(0);
  });

  it('a Strom that came back without the flow (a restart wipes flows) gives a snapshot that says not running', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    const n = c.messages.length;
    f.mock.dropSockets();
    f.mock.removeFlow('f1');
    f.mock.restoreSockets();
    // The snapshot after the drop already says it; the one after the return still does.
    await until(() => c.messages.slice(n).filter((m) => m.type === 'snapshot').length >= 2);
    expect(c.state).toMatchObject({ running: false, flowId: null });
  });

  it('follows a replay that is started later', async () => {
    const f = await fixture({ flows: false });
    const c = await connect(f);
    await first(c);
    for (const g of ['studio-g1', 'studio-g1-a', 'studio-g1-prv', 'studio-g1-prv-a']) f.mock.addGroup('f1', g);
    f.mock.sendEvent({ type: 'FlowStarted', data: { flow_id: 'f1' } });
    await until(() => c.state?.running === true);
    expect(c.state?.flowId).toBe('f1');
  });
});

/** Send a command straight to a Strom replay group, as a Studio on Strom's own proxy would: it sets up what a row starts from. */
const direct = (f: Fixture, group: string, cmd: Record<string, unknown>) =>
  fetch(`${f.stromUrl}/api/replay/f1/${group}/command`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cmd) });
const T = (s: number) => ({ t: String(BigInt(s) * 1_000_000_000n) });
const CLIP = { _id: 'clip-1', type: 'clip', name: 'Goal', streamId: 'cam-1', inT: String(1_800_000_000n * 1_000_000_000n), outT: String(1_800_000_004n * 1_000_000_000n) };

describe('the commands: cut, Take and the active screen', () => {
  const reset = (f: Fixture) => f.mock.removeFlow('f1');
  const playable = (f: Fixture) => { f.mock.setRest('studio-g1', '1800000000000000000', true); f.mock.setRest('studio-g1-a', '1800000000000000000', true); };
  /** The cameras' group holds a cue, and it is paused on it. */
  const cued = async (f: Fixture) => { playable(f); await direct(f, 'studio-g1', { cmd: 'cue', in: T(1_800_000_000), out: T(1_800_000_004) }); };
  /** The clip player is on PGM's bus (input 2 of 4: the clip player of group a) and holds a cue. */
  const onClip = async (f: Fixture) => { playable(f); f.mock.sw.program = 2; await direct(f, 'studio-g1-a', { cmd: 'cue', in: T(1_800_000_000), out: T(1_800_000_004) }); };
  const transport = (cmd: string, fields: Record<string, unknown>, before?: (f: Fixture) => void | Promise<unknown>, name = cmd, screen: 'pgm' | 'prv' = 'pgm') => ({
    name, rest: { method: 'POST' as const, url: `/api/v1/groups/${screen === 'pgm' ? 'g1' : 'g1-prv'}/playback/command`, payload: { cmd, ...fields } }, socket: { cmd, screen, ...fields }, ...(before ? { before } : {}),
  });
  const transportRows = [
    transport('pause', {}, cued, 'pause on the cameras'),
    transport('play', { speed: 0.5 }, cued, 'play on the cameras'),
    transport('seek', { to: T(1_800_000_001) }, cued, 'seek on the cameras'),
    transport('jog', { frames: 1 }, cued, 'jog on the cameras'),
    transport('live', {}, cued, 'live on the cameras'),
    transport('uncue', {}, cued, 'uncue on the cameras'),
    transport('cue', { in: T(1_800_000_000), out: T(1_800_000_003) }, playable, 'raw cue with in and out on the cameras'),
    transport('play', { speed: 1 }, onClip, 'play goes to the clip player when it is on the bus'),
    transport('seek', { to: T(1_800_000_002) }, onClip, 'seek goes to the clip player when it is on the bus'),
    transport('pause', {}, async (f) => { await onClip(f); }, 'PRV is a camera while PGM has the clip player', 'prv'),
    transport('pause', {}, undefined, 'a Strom refusal (409, no media yet) is the same error'),
    transport('play', {}, playable, 'a Strom refusal (409, nothing cued) is the same error'),
    transport('pause', {}, reset, 'no replay running (404)'),
    {
      name: 'cue by clip id (clip route)', rest: { method: 'PUT' as const, url: '/api/v1/groups/g1/playback/clip', payload: { clipId: 'clip-1', play: true } }, socket: { cmd: 'cue', screen: 'pgm', clipId: 'clip-1', play: true },
      before: async (f: Fixture) => { playable(f); await f.db.docs.insert(CLIP as never); },
    },
    {
      name: 'cue by clip id for a clip that does not exist (404)', rest: { method: 'PUT' as const, url: '/api/v1/groups/g1/playback/clip', payload: { clipId: 'nope' } }, socket: { cmd: 'cue', screen: 'pgm', clipId: 'nope' }, before: playable,
    },
    {
      name: 'cue by clip id with no replay running (409)', rest: { method: 'PUT' as const, url: '/api/v1/groups/g1/playback/clip', payload: { clipId: 'clip-1' } }, socket: { cmd: 'cue', screen: 'pgm', clipId: 'clip-1' },
      before: async (f: Fixture) => { await f.db.docs.insert(CLIP as never); f.mock.removeFlow('f1'); },
    },
  ];
  // Each row is run once over REST on one fixture and once over the socket on another; both must leave Strom the same and answer the same.
  const rows: { name: string; rest: { method: 'PUT' | 'POST' | 'DELETE'; url: string; payload?: unknown }; socket: Record<string, unknown>; before?: (f: Fixture) => void | Promise<unknown> }[] = [
    { name: 'cut on PGM', rest: { method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 1 } }, socket: { cmd: 'cut', screen: 'pgm', source: 1 } },
    { name: 'cut on PRV', rest: { method: 'PUT', url: '/api/v1/groups/g1-prv/playback/program', payload: { source: 1 } }, socket: { cmd: 'cut', screen: 'prv', source: 1 } },
    { name: 'cut to a source that does not exist (409)', rest: { method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 7 } }, socket: { cmd: 'cut', screen: 'pgm', source: 7 } },
    { name: 'cut with no replay running (404)', rest: { method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 1 } }, socket: { cmd: 'cut', screen: 'pgm', source: 1 }, before: reset },
    { name: 'Take', rest: { method: 'POST', url: '/api/v1/replay-sets/g1/take' }, socket: { cmd: 'take' } },
    { name: 'Take with no replay running (409)', rest: { method: 'POST', url: '/api/v1/replay-sets/g1/take' }, socket: { cmd: 'take' }, before: reset },
    { name: 'active screen PGM', rest: { method: 'PUT', url: '/api/v1/replay-sets/g1/active-screen', payload: { screen: 'pgm' } }, socket: { cmd: 'active_screen', screen: 'pgm' } },
    { name: 'active screen PRV', rest: { method: 'PUT', url: '/api/v1/replay-sets/g1/active-screen', payload: { screen: 'prv' } }, socket: { cmd: 'active_screen', screen: 'prv' } },
    { name: 'active screen with no replay running (409)', rest: { method: 'PUT', url: '/api/v1/replay-sets/g1/active-screen', payload: { screen: 'pgm' } }, socket: { cmd: 'active_screen', screen: 'pgm' }, before: reset },
    { name: 'set speed on PGM', rest: { method: 'PUT', url: '/api/v1/replay-sets/g1/set-speed', payload: { screen: 'pgm', speed: 0.5 } }, socket: { cmd: 'set_speed', screen: 'pgm', speed: 0.5 } },
    { name: 'set speed backwards on PRV, with no replay running', rest: { method: 'PUT', url: '/api/v1/replay-sets/g1/set-speed', payload: { screen: 'prv', speed: -2 } }, socket: { cmd: 'set_speed', screen: 'prv', speed: -2 }, before: reset },
    { name: 'set the In point, with no replay running', rest: { method: 'PUT', url: '/api/v1/replay-sets/g1/in-point', payload: { t: '1800000000000000000', at: 1800000000000 } }, socket: { cmd: 'set_in_point', t: '1800000000000000000', at: 1800000000000 }, before: reset },
    { name: 'clear the In point', rest: { method: 'DELETE', url: '/api/v1/replay-sets/g1/in-point' }, socket: { cmd: 'clear_in_point' } },
    { name: 'set At clip end, with no replay running', rest: { method: 'PUT', url: '/api/v1/replay-sets/g1/clip-end-action', payload: { endAction: 'loop' } }, socket: { cmd: 'clip_end_action', endAction: 'loop' }, before: reset },
    // ---- the transport commands and cue by id (#230) ----
    ...transportRows,
  ];

  it.each(rows)('$name gives the same result over the socket and over REST', async ({ rest, socket, before }) => {
    const viaRest = await fixture();
    await before?.(viaRest);
    const res = await viaRest.app.inject({ method: rest.method, url: rest.url, ...(rest.payload ? { payload: rest.payload as object } : {}) });

    const viaSocket = await fixture();
    await before?.(viaSocket);
    const c = await connect(viaSocket);
    await first(c);
    const answer = await c.command({ ...socket, seq: 7, client_ref: 'r-7' });

    expect(answer).toMatchObject({ seq: 7, client_ref: 'r-7', cmd: socket['cmd'] });
    if (res.statusCode === 200) {
      expect(answer.type).toBe('ack');
      expect(answer.result).toEqual(res.json());
    } else {
      expect(answer).toMatchObject({ type: 'error', status: res.statusCode, error: res.json().error });
    }
    expect(viaSocket.mock.swPatches).toEqual(viaRest.mock.swPatches);
    expect(viaSocket.mock.sw).toEqual(viaRest.mock.sw);
    expect(viaSocket.mock.commands).toEqual(viaRest.mock.commands);
  });

  it('sends a transport command to the group of the player on the screen\'s bus, and only there', async () => {
    const f = await fixture();
    await onClip(f);
    const before = f.mock.commands.length;
    const c = await connect(f);
    await first(c);
    expect((await c.command({ cmd: 'pause', screen: 'pgm', seq: 1 })).type).toBe('ack');
    expect((await c.command({ cmd: 'pause', screen: 'prv', seq: 2 })).type).toBe('ack');
    expect(f.mock.commands.slice(before)).toEqual([{ cmd: 'pause' }, { cmd: 'pause' }]);
    const log = f.mock.requests.filter((r) => r.endsWith('/command')).slice(-2);
    expect(log).toEqual(['POST /api/replay/f1/studio-g1-a/command', 'POST /api/replay/f1/studio-g1-prv/command']);
  });

  it('refuses a cmd that is not one of the seven, over REST and over the socket, and sends nothing to Strom', async () => {
    const f = await fixture();
    playable(f);
    const c = await connect(f);
    await first(c);
    for (const cmd of ['follow', 'unfollow', 'speed', 'ramp', 'end']) {
      const res = await f.app.inject({ method: 'POST', url: '/api/v1/groups/g1/playback/command', payload: { cmd } });
      expect(res.statusCode).toBe(400);
      expect(await c.command({ cmd, screen: 'pgm', seq: cmd })).toMatchObject({ type: 'error', status: 400 });
    }
    expect(f.mock.commands).toEqual([]);
  });

  it('refuses a raw cue without in and out, also with a clipId and only one of them', async () => {
    const f = await fixture();
    playable(f);
    const c = await connect(f);
    await first(c);
    expect((await f.app.inject({ method: 'POST', url: '/api/v1/groups/g1/playback/command', payload: { cmd: 'cue' } })).statusCode).toBe(400);
    expect(await c.command({ cmd: 'cue', screen: 'pgm', seq: 1 })).toMatchObject({ type: 'error', status: 400 });
    expect(await c.command({ cmd: 'cue', screen: 'pgm', seq: 2, clipId: 'x', in: T(1) })).toMatchObject({ type: 'error', status: 400 });
    expect(f.mock.commands).toEqual([]);
  });

  it('answers 503 without Strom on the REST route', async () => {
    const f = await fixture();
    const bare = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, f.db, {} as Services);
    expect((await bare.inject({ method: 'POST', url: '/api/v1/groups/g1/playback/command', payload: { cmd: 'pause' } })).statusCode).toBe(503);
    await bare.close();
  });

  it('keeps the order: commands sent one after the other are run and answered in that order', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    const from = c.messages.length;
    // Sent without waiting for an answer. Each cut would be lost or doubled if they ran side by side.
    c.send({ cmd: 'cut', screen: 'pgm', source: 1, seq: 1 });
    c.send({ cmd: 'cut', screen: 'pgm', source: 0, seq: 2 });
    c.send({ cmd: 'take', seq: 3 });
    c.send({ cmd: 'cut', screen: 'pgm', source: 1, seq: 4 });
    c.send({ cmd: 'active_screen', screen: 'pgm', seq: 5 });
    await c.waitFor((m) => m.seq === 5 && m.type === 'ack', from);
    expect(c.messages.slice(from).filter((m) => m.type === 'ack' || m.type === 'error').map((m) => [m.seq, m.type])).toEqual([[1, 'ack'], [2, 'ack'], [3, 'ack'], [4, 'ack'], [5, 'ack']]);
    // Group a's clip player (2), group a's camera (0), then the Take puts b on air, and its clip player is 3; the strip goes to b (set 1).
    expect(f.mock.swPatches).toEqual([{ program: 2 }, { program: 0 }, { program: 1, preview: 0 }, { program: 3 }, { strip_set: 1 }]);
  });

  it('answers a message it cannot run with an error that echoes its seq and client_ref, and carries on', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    expect(await c.command({ cmd: 'nonsense', seq: 'a', client_ref: 'x' })).toMatchObject({ type: 'error', code: 'invalid', status: 400, seq: 'a', client_ref: 'x', cmd: 'nonsense' });
    expect(await c.command({ cmd: 'cut', screen: 'pgm', source: -1, seq: 2 })).toMatchObject({ type: 'error', code: 'invalid', seq: 2 });
    expect(await c.command({ cmd: 'active_screen', screen: 'both', seq: 3 })).toMatchObject({ type: 'error', code: 'invalid', seq: 3 });
    const from = c.messages.length;
    c.ws.send('not json');
    expect(await c.waitFor((m) => m.type === 'error', from)).toMatchObject({ code: 'invalid', seq: null });
    expect(await c.command({ cmd: 'cut', screen: 'pgm', source: 1, seq: 4 })).toMatchObject({ type: 'ack', seq: 4, result: { program: 1 } });
  });
});

describe('the active screen is shared', () => {
  it('set from one client it reaches the others, moves the strip, and a REST call does the same (last writer wins)', async () => {
    const f = await fixture();
    const a = await connect(f);
    const b = await connect(f);
    expect((await first(a)).state.activeScreen).toBe('prv');
    await first(b);
    // Over the socket from A: B hears it, and the strip moved to the group that holds PGM's role (a, set 0)... after it was on b's (set 1) for PRV.
    expect(await a.command({ cmd: 'active_screen', screen: 'prv', seq: 1 })).toMatchObject({ type: 'ack', result: { screen: 'prv', side: 'b', stripSet: 1 } });
    await until(() => b.state?.stripSet === 1);
    expect(f.mock.sw.strip_set).toBe(1);
    expect(await a.command({ cmd: 'active_screen', screen: 'pgm', seq: 2 })).toMatchObject({ type: 'ack', result: { screen: 'pgm', side: 'a', stripSet: 0 } });
    await until(() => b.state?.activeScreen === 'pgm' && b.state?.stripSet === 0);
    expect(f.mock.sw.strip_set).toBe(0);
    expect(a.state?.activeScreen).toBe('pgm');
    // By REST from a script: both hear it.
    const res = await f.app.inject({ method: 'PUT', url: '/api/v1/replay-sets/g1/active-screen', payload: { screen: 'prv' } });
    expect(res.json()).toEqual({ screen: 'prv', side: 'b', stripSet: 1 });
    await until(() => a.state?.activeScreen === 'prv' && b.state?.activeScreen === 'prv' && b.state?.stripSet === 1);
    // A client that comes later starts from it.
    expect((await first(await connect(f))).state.activeScreen).toBe('prv');
    expect(a.gaps + b.gaps).toBe(0);
  });

  it('is not set when the strip could not be moved', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    f.mock.failSw = { status: 500 };
    expect(await c.command({ cmd: 'active_screen', screen: 'pgm', seq: 1 })).toMatchObject({ type: 'error', code: 'upstream', status: 502 });
    expect(c.state?.activeScreen).toBe('prv');
    expect((await f.app.inject({ method: 'PUT', url: '/api/v1/replay-sets/nope/active-screen', payload: { screen: 'pgm' } })).statusCode).toBe(404);
    expect((await f.app.inject({ method: 'PUT', url: '/api/v1/replay-sets/g1/active-screen', payload: { screen: 'both' } })).statusCode).toBe(400);
  });
});

describe('the set speed is shared', () => {
  const put = (f: Fixture, screen: 'pgm' | 'prv', speed: number) => f.app.inject({ method: 'PUT', url: '/api/v1/replay-sets/g1/set-speed', payload: { screen, speed } });
  const speeds = (c: Client) => [c.state?.screens.pgm.setSpeed, c.state?.screens.prv.setSpeed];

  it('is 1 by default, reaches every client from the socket and from REST, sends nothing to Strom, and moves with its group on a Take', async () => {
    const f = await fixture();
    const a = await connect(f);
    const b = await connect(f);
    expect((await first(a)).state.screens.pgm.setSpeed).toBe(1);
    await first(b);
    const patches = f.mock.swPatches.length;
    expect(await a.command({ cmd: 'set_speed', screen: 'pgm', speed: 0.5, seq: 1 })).toMatchObject({ type: 'ack', result: { screen: 'pgm', side: 'a', speed: 0.5 } });
    await until(() => b.state?.screens.pgm.setSpeed === 0.5);
    expect((await put(f, 'prv', -1)).json()).toEqual({ screen: 'prv', side: 'b', speed: -1 });
    await until(() => String(speeds(a)) === '0.5,-1' && String(speeds(b)) === '0.5,-1');
    expect(f.mock.commands).toEqual([]);
    expect(f.mock.swPatches).toHaveLength(patches);
    await f.app.inject({ method: 'POST', url: '/api/v1/replay-sets/g1/take' });
    await until(() => String(speeds(b)) === '-1,0.5');
    expect((await first(await connect(f))).state.screens.prv.setSpeed).toBe(0.5);
    // PGM is group b's now.
    expect((await put(f, 'pgm', 2)).json()).toMatchObject({ side: 'b', speed: 2 });
  });

  it('refuses a speed that is not a finite number, and a set that does not exist', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    expect(await c.command({ cmd: 'set_speed', screen: 'pgm', speed: 'fast', seq: 1 })).toMatchObject({ type: 'error', code: 'invalid' });
    expect((await f.app.inject({ method: 'PUT', url: '/api/v1/replay-sets/nope/set-speed', payload: { screen: 'pgm', speed: 1 } })).statusCode).toBe(404);
  });

  it('goes back to 1 when its group reaches live, not while it stays live, and the other group keeps its own', async () => {
    const f = await fixture();
    f.mock.setRest('studio-g1', '1800000000000000000', true);
    const c = await connect(f);
    await first(c);
    await put(f, 'pgm', 0.5);
    await put(f, 'prv', 0.25);
    await until(() => String(speeds(c)) === '0.5,0.25');
    await sleep(150); // live all along: the value stays
    expect(speeds(c)).toEqual([0.5, 0.25]);
    f.mock.setRest('studio-g1', '1799999990000000000', false);
    f.mock.pushState('studio-g1');
    await until(() => c.state?.screens.pgm.mode.state === 'paused');
    expect(speeds(c)).toEqual([0.5, 0.25]);
    f.mock.setRest('studio-g1', '1800000000000000000', true);
    f.mock.pushState('studio-g1');
    await until(() => c.state?.screens.pgm.setSpeed === 1);
    expect(c.state?.screens.prv.setSpeed).toBe(0.25);
  });

  it('a value set while nobody follows is not undone by what was last seen of the player', async () => {
    const f = await fixture();
    f.mock.setRest('studio-g1', '1800000000000000000', false);
    const a = await connect(f);
    await first(a);
    await until(() => a.state?.screens.pgm.mode.state === 'paused');
    a.close();
    await sleep(50);
    f.mock.setRest('studio-g1', '1800000000000000000', true);
    await put(f, 'pgm', 0.5);
    const b = await connect(f);
    await first(b);
    await until(() => b.state?.screens.pgm.mode.state === 'live');
    expect(b.state?.screens.pgm.setSpeed).toBe(0.5);
  });

  it('is 1 again after a stop', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    await put(f, 'pgm', 0.5);
    await until(() => c.state?.screens.pgm.setSpeed === 0.5);
    expect((await f.app.inject({ method: 'DELETE', url: '/api/v1/groups/g1/playback' })).statusCode).toBe(200);
    await until(() => c.state?.screens.pgm.setSpeed === 1);
  });

  it('is 1 again after a start', async () => {
    const f = await fixture();
    await put(f, 'pgm', 0.5);
    await put(f, 'prv', -1);
    await startReplayFlow(f.services, { groupId: 'g1', name: 'G', members: [{ streamId: 'cam-1', label: 'Camera 1' }], onAir: 'a', tams: { ...f.services.tams!, isOsc: false } as TamsClient, timing: { timeoutMs: 2000, pollMs: 5 } as never });
    const c = await connect(f);
    expect((await first(c)).state.screens).toMatchObject({ pgm: { setSpeed: 1 }, prv: { setSpeed: 1 } });
  });
});

describe('who may connect', () => {
  it('needs the shared key like the rest of /api/v1, and a replay set that exists', async () => {
    const f = await fixture({ apiKey: 'secret' });
    await expect(Client.open(`${f.url}/g1/ws`)).rejects.toThrow(/401|socket hang up|Unexpected/);
    await expect(Client.open(`${f.url}/g1/ws`, { authorization: 'Bearer wrong' })).rejects.toThrow();
    const ok = await connect(f, 'g1', { authorization: 'Bearer secret' });
    expect((await first(ok)).state.running).toBe(true);
    const viaHeader = await connect(f, 'g1', { 'x-api-key': 'secret' });
    expect((await first(viaHeader)).state.running).toBe(true);
    await expect(Client.open(`${f.url}/nope/ws`, { authorization: 'Bearer secret' })).rejects.toThrow(/404/);
  });

  it('stops following Strom when the last client leaves, and the app closes with a client connected', async () => {
    const f = await fixture();
    const a = await connect(f);
    const b = await connect(f);
    await first(a);
    await first(b);
    await until(() => f.mock.eventSockets.size === 1);
    a.close();
    await sleep(100);
    expect(f.mock.eventSockets.size).toBe(1);
    b.close();
    await until(() => f.mock.eventSockets.size === 0);
    const last = await connect(f);
    await first(last);
    // closing the app (afterEach) must not wait for this client
  });
});

describe('a command in flight when the connection drops', () => {
  const ctx = {} as CommandContext;
  const deferred = () => {
    let release!: (v: { ok: true; value: unknown }) => void;
    const promise = new Promise<{ ok: true; value: unknown }>((r) => { release = r; });
    return { promise, release };
  };

  it('is rejected, not retried; those waiting behind it never start; nothing is sent after the close', async () => {
    const gate = deferred();
    const ran: string[] = [];
    const table: Record<string, CommandDef<any>> = {
      slow: { args: z.object({}), run: async () => { ran.push('slow'); return gate.promise; } },
      quick: { args: z.object({}), run: async () => { ran.push('quick'); return { ok: true, value: 'done' }; } },
    };
    const sent: Outgoing[] = [];
    const conn = new Connection(ctx, (m) => sent.push(m), () => null, table);
    const inFlight = conn.receive(JSON.stringify({ cmd: 'slow', seq: 1, client_ref: 'a' }));
    const queued = conn.receive(JSON.stringify({ cmd: 'quick', seq: 2, client_ref: 'b' }));
    await until(() => ran.length === 1);
    conn.close();
    await Promise.all([inFlight, queued]);
    // Strom's answer arrives after the close: it goes nowhere.
    gate.release({ ok: true, value: 'late' });
    await sleep(20);
    expect(ran).toEqual(['slow']);
    expect(sent).toEqual([]);
    // Asked for the answer by code, both are rejected with the connection's own code.
    const again = await conn.submit('slow', 3, 'c', {});
    expect(again).toMatchObject({ type: 'error', code: 'connection_closed', seq: 3, client_ref: 'c' });
    expect(ran).toEqual(['slow']);
  });

  it('answers each rejected command with its own seq and client_ref', async () => {
    const gate = deferred();
    const table: Record<string, CommandDef<any>> = { slow: { args: z.object({}), run: () => gate.promise } };
    const conn = new Connection(ctx, () => undefined, () => null, table);
    const one = conn.submit('slow', 1, 'a', {});
    const two = conn.submit('slow', 2, 'b', {});
    conn.close();
    expect(await one).toMatchObject({ type: 'error', code: 'connection_closed', seq: 1, client_ref: 'a' });
    expect(await two).toMatchObject({ type: 'error', code: 'connection_closed', seq: 2, client_ref: 'b' });
    gate.release({ ok: true, value: null });
  });

  it('over a real socket: a cut that Strom is slow to answer is not answered to a client that left, and the next client is not held up', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    f.mock.hangSw = 1;
    c.send({ cmd: 'cut', screen: 'pgm', source: 1, seq: 1 });
    await until(() => f.mock.hangSw === 0);
    c.close();
    await until(() => c.closed);
    const other = await connect(f);
    await first(other);
    // The hung call is cut off by the replay's own time limit, not by this client; nothing the client left behind is sent to the new one as an answer.
    expect(other.messages.filter((m) => m.type === 'ack' || m.type === 'error')).toEqual([]);
  });

  it('keeps the table open for the next commands: one entry is all a new command needs', () => {
    expect(Object.keys(COMMANDS).sort()).toEqual(['active_screen', 'clear_in_point', 'clip_end_action', 'cue', 'cut', 'dsk', 'jog', 'live', 'pause', 'play', 'seek', 'set_in_point', 'set_speed', 'take', 'uncue']);
  });
});

describe('the library change notice (#276)', () => {
  it('reaches every client of the replay set, without a seq and without breaking the changes\' count', async () => {
    const f = await fixture();
    const a = await connect(f);
    const b = await connect(f);
    await first(a);
    await first(b);
    const res = await f.app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g1', t: '5' } });
    expect(res.statusCode).toBe(201);
    for (const c of [a, b]) {
      expect(await c.waitFor((m) => m.type === 'library', 0, 1000)).toEqual({ type: 'library', groupId: 'g1', lists: ['marks'] });
    }
    // A write under the PRV group's id goes to the same replay set; another replay's does not.
    await f.app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'other', t: '5' } });
    await f.app.inject({ method: 'POST', url: '/api/v1/groups/g1-prv/tags', payload: { name: 'Card' } });
    await a.waitFor((m) => m.type === 'library' && m.lists[0] === 'tags');
    expect(a.messages.filter((m) => m.type === 'library')).toHaveLength(2);
    await f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 1 } });
    await until(() => a.state?.screens.pgm.input === 1);
    expect(a.gaps).toBe(0);
  });
});

describe('ReplayHub', () => {
  it('follows a replay while someone listens and lets go of Strom with the last', async () => {
    const mock = new MockStrom();
    for (const g of ['studio-g1', 'studio-g1-a', 'studio-g1-prv', 'studio-g1-prv-a']) mock.addGroup('f1', g);
    const strom = new StromClient({ url: await mock.listen(), key: undefined });
    const db = fakeDb();
    await db.docs.insert({ _id: 'g1', type: 'replay-set', onAir: 'a' } as never);
    const hub = new ReplayHub({ services: { strom }, db }, { refreshMs: 20 });
    try {
      const got: ServerMessage[] = [];
      const stop = await hub.subscribe('g1', (m) => got.push(m));
      expect(got[0]).toMatchObject({ type: 'snapshot', state: { running: true, activeScreen: 'prv' } });
      expect(hub.following).toBe(1);
      hub.setActiveScreen('g1', 'pgm');
      expect(got[1]).toMatchObject({ type: 'change', seq: 2, changes: [{ path: 'activeScreen', value: 'pgm' }] });
      // A replay set nobody follows still keeps its active screen.
      stop();
      expect(hub.following).toBe(0);
      hub.setActiveScreen('g1', 'prv');
      const again: ServerMessage[] = [];
      await (await hub.subscribe('g1', (m) => again.push(m)))();
      expect(again[0]).toMatchObject({ type: 'snapshot', state: { activeScreen: 'prv' } });
      await until(() => mock.eventSockets.size === 0);
    } finally {
      hub.close();
      await mock.close();
    }
  });
});

describe('the waiting In point (#277)', () => {
  const T1 = '1800000000000000000';
  const T2 = '1800000002000000000';
  const clip = (inT: string, groupId = 'g1') => ({ groupId, name: 'c', streamId: 'cam-1', inT, outT: '1800000009000000000' });

  it('is one per replay set, a second replaces it, every client hears it and a new one has it in its snapshot', async () => {
    const f = await fixture();
    const a = await connect(f);
    const b = await connect(f);
    expect((await first(a)).state.inPoint).toBeNull();
    await first(b);
    expect(await a.command({ cmd: 'set_in_point', t: T1, at: 1, seq: 1 })).toMatchObject({ type: 'ack', result: { inPoint: { t: T1, at: 1 } } });
    await until(() => b.state?.inPoint?.t === T1);
    await f.app.inject({ method: 'PUT', url: '/api/v1/replay-sets/g1/in-point', payload: { t: T2, at: 2 } });
    await until(() => a.state?.inPoint?.t === T2 && b.state?.inPoint?.t === T2);
    expect((await first(await connect(f))).state.inPoint).toEqual({ t: T2, at: 2 });
    expect(await b.command({ cmd: 'clear_in_point', seq: 2 })).toMatchObject({ type: 'ack' });
    await until(() => a.state?.inPoint === null && b.state?.inPoint === null);
    expect(a.gaps + b.gaps).toBe(0);
  });

  it('is cleared when a clip is created from it, and left by a clip with another In, another group\'s clip and a changed clip', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    await c.command({ cmd: 'set_in_point', t: T1, at: 1, seq: 1 });
    await until(() => c.state?.inPoint?.t === T1);
    const other = (await f.app.inject({ method: 'POST', url: '/api/v1/clips', payload: clip(T2) })).json();
    await f.app.inject({ method: 'POST', url: '/api/v1/clips', payload: clip(T1, 'g2') });
    await f.app.inject({ method: 'PATCH', url: `/api/v1/clips/${other.id}`, payload: { inT: T1 } });
    await sleep(100);
    expect(c.state?.inPoint?.t).toBe(T1);
    expect((await f.app.inject({ method: 'POST', url: '/api/v1/clips', payload: clip(T1) })).statusCode).toBe(201);
    await until(() => c.state?.inPoint === null);
  });

  it('refuses a time that is not one, and a set that does not exist', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    expect(await c.command({ cmd: 'set_in_point', t: 'now', at: 1, seq: 1 })).toMatchObject({ type: 'error', code: 'invalid' });
    expect((await f.app.inject({ method: 'PUT', url: '/api/v1/replay-sets/nope/in-point', payload: { t: T1, at: 1 } })).statusCode).toBe(404);
    expect((await f.app.inject({ method: 'DELETE', url: '/api/v1/replay-sets/nope/in-point' })).statusCode).toBe(404);
  });
});

describe('"At clip end" is shared (#278)', () => {
  const put = (f: Fixture, endAction: string, id = 'g1') => f.app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${id}/clip-end-action`, payload: { endAction } });

  it('is freeze by default, and a change from the socket or REST reaches every client and is on the set', async () => {
    const f = await fixture();
    const a = await connect(f);
    const b = await connect(f);
    expect((await first(a)).state.clipEndAction).toBe('freeze');
    await first(b);
    expect(await a.command({ cmd: 'clip_end_action', endAction: 'loop', seq: 1 })).toMatchObject({ type: 'ack', result: { endAction: 'loop' } });
    await b.waitFor((m) => m.type === 'change' && m.changes.some((c: any) => c.path === 'clipEndAction' && c.value === 'loop'), 0, 1000);
    expect((await put(f, 'live')).json()).toEqual({ endAction: 'live' });
    await until(() => a.state?.clipEndAction === 'live' && b.state?.clipEndAction === 'live', 1000);
    expect(await f.db.docs.get('g1')).toMatchObject({ clipEndAction: 'live' });
    expect(a.gaps + b.gaps).toBe(0);
  });

  it('is still there in a new app on the same database', async () => {
    const f = await fixture();
    await put(f, 'loop');
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, f.db, f.services);
    try {
      await app.listen({ port: 0, host: '127.0.0.1' });
      const c = await Client.open(`ws://127.0.0.1:${(app.server.address() as { port: number }).port}/api/v1/replay-sets/g1/ws`);
      clients.push(c);
      expect((await first(c)).state.clipEndAction).toBe('loop');
    } finally {
      for (const c of clients.splice(0)) c.close();
      await app.close();
    }
  });

  it('is how a clip cued over the socket with no endAction ends', async () => {
    const f = await fixture();
    f.mock.setRest('studio-g1', '1800000000000000000', true);
    f.mock.setRest('studio-g1-a', '1800000000000000000', true);
    await f.db.docs.insert({ _id: 'clip-1', type: 'clip', name: 'Goal', streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000004000000000' } as never);
    const c = await connect(f);
    await first(c);
    await c.command({ cmd: 'clip_end_action', endAction: 'live', seq: 1 });
    expect(await c.command({ cmd: 'cue', screen: 'pgm', clipId: 'clip-1', seq: 2 })).toMatchObject({ type: 'ack' });
    expect(f.mock.commands.find((m) => m['cmd'] === 'cue')).toMatchObject({ end_action: 'live' });
  });

  it('refuses a value that is not one, and a set that does not exist', async () => {
    const f = await fixture();
    const c = await connect(f);
    await first(c);
    expect(await c.command({ cmd: 'clip_end_action', endAction: 'stop', seq: 1 })).toMatchObject({ type: 'error', code: 'invalid' });
    expect((await put(f, 'stop')).statusCode).toBe(400);
    expect((await put(f, 'loop', 'nope')).statusCode).toBe(404);
  });

  it('keeps the other fields of the set, and survives a Take and a rename', async () => {
    const f = await fixture();
    await put(f, 'loop');
    await f.app.inject({ method: 'POST', url: '/api/v1/replay-sets/g1/take' });
    await f.app.inject({ method: 'PATCH', url: '/api/v1/replay-sets/g1', payload: { name: 'renamed' } });
    expect(await f.db.docs.get('g1')).toMatchObject({ clipEndAction: 'loop', onAir: 'b', name: 'renamed' });
  });
});

describe('the clip on a screen (#279)', () => {
  const IN = String(1_800_000_000n * 1_000_000_000n);
  const clipDoc = (id: string) => ({ _id: id, type: 'clip', groupId: 'g1', name: id, streamId: 'cam-flow-1', inT: IN, outT: String(BigInt(IN) + 4_000_000_000n) });
  const source = 'tams+https://gw.test/flows/cam-flow-1';
  const cue = { source, in: T(1_800_000_000), out: T(1_800_000_004) };
  const tickers: ReturnType<typeof setInterval>[] = [];
  afterEach(() => { for (const t of tickers.splice(0)) clearInterval(t); });

  /** A replay whose players report their state all the time, as Strom's do; PGM's bus holds group a's clip player. */
  async function onClipPlayer(): Promise<Fixture> {
    const f = await fixture();
    for (const g of ['studio-g1', 'studio-g1-a', 'studio-g1-prv', 'studio-g1-prv-a']) f.mock.setRest(g, IN, true);
    f.mock.sw.program = 2;
    await f.db.docs.insert(clipDoc('clip-1') as never);
    await f.db.docs.insert(clipDoc('clip-2') as never);
    tickers.push(setInterval(() => { for (const g of ['studio-g1', 'studio-g1-a', 'studio-g1-prv', 'studio-g1-prv-a']) f.mock.pushState(g); }, 40));
    return f;
  }
  const two = async (f: Fixture) => {
    const a = await connect(f);
    const b = await connect(f);
    await first(a);
    await first(b);
    return [a, b] as const;
  };
  const pgm = (c: Client) => ({ clip: c.state?.screens.pgm.clip, mode: c.state?.screens.pgm.mode.state });
  /** Both clients show it, within a second. */
  const both = async (a: Client, b: Client, id: string | null, mode: string, camera = 0) => {
    const want = JSON.stringify({ clip: { id, camera }, mode });
    await until(() => JSON.stringify(pgm(a)) === want && JSON.stringify(pgm(b)) === want, 1000);
  };
  const post = (f: Fixture, payload: object, screen = 'g1') => f.app.inject({ method: 'POST', url: `/api/v1/groups/${screen}/playback/command`, payload });

  it.each(['socket', 'REST'] as const)('a cue with a clipId over %s gives every client the clip and the clip player\'s mode, and Strom does not get the id', async (route) => {
    const f = await onClipPlayer();
    const [a, b] = await two(f);
    if (route === 'socket') expect(await a.command({ cmd: 'cue', screen: 'pgm', clipId: 'clip-1', ...cue, seq: 1 })).toMatchObject({ type: 'ack' });
    else expect((await post(f, { cmd: 'cue', clipId: 'clip-1', ...cue })).statusCode).toBe(200);
    // Held on its first frame: paused, not playing.
    await both(a, b, 'clip-1', 'paused');
    expect(f.mock.commands).toEqual([{ cmd: 'cue', ...cue }]);
    await post(f, { cmd: 'play', speed: 1 });
    await both(a, b, 'clip-1', 'playing');
    await post(f, { cmd: 'pause' });
    await both(a, b, 'clip-1', 'paused');
    await post(f, { cmd: 'live' });
    await both(a, b, null, 'live');
    expect(a.gaps + b.gaps).toBe(0);
  });

  it('a cue with no id, uncue and DELETE .../playback/clip leave no clip and keep the camera', async () => {
    const f = await onClipPlayer();
    const [a, b] = await two(f);
    const withId = async () => {
      await post(f, { cmd: 'cue', clipId: 'clip-1', ...cue });
      await both(a, b, 'clip-1', 'paused');
    };
    const cleared = () => until(() => [a, b].every((c) => c.state?.screens.pgm.clip?.id === null && c.state.screens.pgm.clip.camera === 0), 1000);
    await withId();
    await post(f, { cmd: 'cue', ...cue });
    await cleared();
    await withId();
    await post(f, { cmd: 'uncue' });
    await cleared();
    await withId();
    expect((await f.app.inject({ method: 'DELETE', url: '/api/v1/groups/g1/playback/clip' })).statusCode).toBe(200);
    await cleared();
  });

  it('a cue, a Back to live or an uncue sent straight to Strom leaves no clip, also when nobody was following', async () => {
    const f = await onClipPlayer();
    const [a, b] = await two(f);
    for (const sent of [{ cmd: 'cue', source, in: T(1_800_000_001), out: T(1_800_000_003) }, { cmd: 'uncue' }, { cmd: 'live' }]) {
      await post(f, { cmd: 'cue', clipId: 'clip-1', ...cue });
      await both(a, b, 'clip-1', 'paused');
      await sleep(120); // the player reports the cue (every 40 ms here) before something else changes it
      await direct(f, 'studio-g1-a', sent);
      await until(() => a.state?.screens.pgm.clip?.id === null && b.state?.screens.pgm.clip?.id === null, 1000);
    }
    a.close();
    b.close();
    await until(() => f.mock.eventSockets.size === 0);
    await post(f, { cmd: 'cue', clipId: 'clip-1', ...cue });
    await direct(f, 'studio-g1-a', { cmd: 'live' });
    const c = await connect(f);
    await first(c);
    await until(() => c.state?.screens.pgm.mode.state === 'live' && c.state.screens.pgm.clip?.id === null, 1000);
  });

  it('the clip cue route and a playlist run give the id', async () => {
    const f = await onClipPlayer();
    const [a, b] = await two(f);
    expect((await f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip', payload: { clipId: 'clip-2' } })).statusCode).toBe(200);
    await both(a, b, 'clip-2', 'paused');
    await f.db.docs.insert({ _id: 'p1', type: 'playlist', groupId: 'g1', name: 'L', autoPlay: false, items: [{ entryId: 'e1', clipId: 'clip-1', speed: 1 }] } as never);
    expect((await f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/playlist', payload: { playlistId: 'p1' } })).statusCode).toBe(200);
    await until(() => a.state?.screens.pgm.clip?.id === 'clip-1' && b.state?.screens.pgm.clip?.id === 'clip-1', 1000);
    await f.app.inject({ method: 'DELETE', url: '/api/v1/groups/g1/playback/playlist' });
    await until(() => a.state?.screens.pgm.clip?.id === null && b.state?.screens.pgm.clip?.id === null, 1000);
  });

  it('a clipId on a command other than a cue is not sent to Strom either', async () => {
    const f = await onClipPlayer();
    await post(f, { cmd: 'cue', clipId: 'clip-1', ...cue });
    for (const cmd of ['play', 'pause', 'uncue', 'live']) expect((await post(f, { cmd, clipId: 'clip-1' })).statusCode).toBe(200);
    expect(f.mock.commands).toEqual([{ cmd: 'cue', ...cue }, { cmd: 'play' }, { cmd: 'pause' }, { cmd: 'uncue' }, { cmd: 'live' }]);
  });

  it('a playlist run moves the id on to the next entry, with no moment without a clip', async () => {
    const f = await onClipPlayer();
    const [a, b] = await two(f);
    // Another In than clip-1: the player's readings then tell the two cues apart.
    const later = String(BigInt(IN) + 1_000_000_000n);
    await f.db.docs.insert({ ...clipDoc('clip-3'), inT: later } as never);
    await f.db.docs.insert({ _id: 'p2', type: 'playlist', groupId: 'g1', name: 'L', autoPlay: false, items: [{ entryId: 'e1', clipId: 'clip-1', speed: 1 }, { entryId: 'e2', clipId: 'clip-3', speed: 1 }] } as never);
    const playlist = '/api/v1/groups/g1/playback/playlist';
    expect((await f.app.inject({ method: 'PUT', url: playlist, payload: { playlistId: 'p2' } })).statusCode).toBe(200);
    await until(() => a.state?.screens.pgm.clip?.id === 'clip-1' && b.state?.screens.pgm.clip?.id === 'clip-1', 1000);
    await until(() => runnersOf(f.services).get('g1/a')?.runner.status().state === 'held');
    const seen: (string | null | undefined)[] = [];
    a.ws.on('message', () => seen.push(a.state?.screens.pgm.clip?.id));

    // The first frame of the next entry is slow to come, so the player reports the new cue well before the run has moved on.
    const wait = CUE_WAIT.timeoutMs;
    CUE_WAIT.timeoutMs = 500;
    f.mock.onAirNever = true;
    try {
      expect((await f.app.inject({ method: 'POST', url: `${playlist}/next` })).statusCode).toBe(200);
    } finally {
      CUE_WAIT.timeoutMs = wait;
    }
    await until(() => a.state?.screens.pgm.clip?.id === 'clip-3' && b.state?.screens.pgm.clip?.id === 'clip-3', 1000);
    expect(seen.filter((id) => id !== 'clip-1' && id !== 'clip-3')).toEqual([]);
  });

  it('a Take moves the clip and the mode with their group', async () => {
    const f = await onClipPlayer();
    const [a, b] = await two(f);
    await post(f, { cmd: 'cue', clipId: 'clip-1', ...cue });
    await both(a, b, 'clip-1', 'paused');
    expect((await f.app.inject({ method: 'POST', url: '/api/v1/replay-sets/g1/take' })).statusCode).toBe(200);
    await until(() => [a, b].every((c) => c.state?.screens.prv.clip?.id === 'clip-1' && c.state.screens.prv.mode.state === 'paused' && c.state.screens.pgm.clip === null && c.state.screens.pgm.mode.state === 'live'), 1000);
  });

  it('an angle change keeps the clip and changes the camera', async () => {
    const f = await onClipPlayer();
    f.mock.secondCamera = true;
    f.mock.swInputs = 6;
    f.mock.sw.program = 4;
    f.mock.sw.preview = 2;
    const [a, b] = await two(f);
    const clip = (payload: object) => f.app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip', payload });
    expect((await clip({ clipId: 'clip-1' })).statusCode).toBe(200);
    await both(a, b, 'clip-1', 'paused', 0);
    expect((await clip({ clipId: 'clip-1', streamId: 'cam-flow-2', keepPosition: true })).statusCode).toBe(200);
    await both(a, b, 'clip-1', 'paused', 1);
  });
});

describe('the playlist run on each screen (#302)', () => {
  const IN = String(1_800_000_000n * 1_000_000_000n);
  const PLAYLIST = '/api/v1/groups/g1/playback/playlist';

  /** Two clips and a playlist of them. The hub's timer is a minute away, so what arrives was sent because the run changed. */
  async function withPlaylist(opts: { autoPlay: boolean; failSource?: string }): Promise<Fixture> {
    const f = await fixture({ playlistMs: 60_000, timeScale: 0.25, ...(opts.failSource ? { failSource: opts.failSource } : {}) });
    for (const g of ['studio-g1', 'studio-g1-a', 'studio-g1-prv', 'studio-g1-prv-a']) f.mock.setRest(g, IN, true);
    for (const n of [1, 2]) await f.db.docs.insert({ _id: `clip-${n}`, type: 'clip', groupId: 'g1', name: `clip-${n}`, streamId: `cam-flow-${n}`, inT: IN, outT: String(BigInt(IN) + 4_000_000_000n) } as never);
    const items = [{ entryId: 'e1', clipId: 'clip-1', speed: 1 }, { entryId: 'e2', clipId: 'clip-2', speed: 1 }];
    await f.db.docs.insert({ _id: 'p1', type: 'playlist', groupId: 'g1', name: 'L', autoPlay: opts.autoPlay, items } as never);
    return f;
  }
  const post = (f: Fixture, path: string) => f.app.inject({ method: 'POST', url: `${PLAYLIST}/${path}` });
  const start = (f: Fixture) => f.app.inject({ method: 'PUT', url: PLAYLIST, payload: { playlistId: 'p1' } });
  const run = (c: Client, screen: 'pgm' | 'prv' = 'pgm') => c.state?.screens[screen].playlist;
  const shows = (c: Client, state: string, entryId: string) => until(() => run(c)?.state === state && run(c)?.entryId === entryId, 3000);

  it('sends start, pause, resume, the wait, the next entry, the end and a stop as they happen', async () => {
    const f = await withPlaylist({ autoPlay: false });
    const c = await connect(f);
    expect((await first(c)).state.screens).toMatchObject({ pgm: { playlist: null }, prv: { playlist: null } });
    expect((await start(f)).statusCode).toBe(200);
    await shows(c, 'running', 'e1');
    expect(run(c)).toEqual({ playlistId: 'p1', state: 'running', entryId: 'e1', index: 0, total: 2 });
    expect(c.state?.playlist).toEqual(run(c));
    expect(run(c, 'prv')).toBeNull();
    expect((await post(f, 'pause')).statusCode).toBe(200);
    await shows(c, 'paused', 'e1');
    expect((await post(f, 'resume')).statusCode).toBe(200);
    await shows(c, 'running', 'e1');
    await shows(c, 'held', 'e1');
    expect((await post(f, 'next')).statusCode).toBe(200);
    await shows(c, 'running', 'e2');
    await shows(c, 'held', 'e2');
    expect((await post(f, 'next')).statusCode).toBe(200); // past the last entry: the end
    await until(() => run(c) === null && c.state?.playlist === null, 1000);
    expect((await start(f)).statusCode).toBe(200);
    await shows(c, 'running', 'e1');
    await f.app.inject({ method: 'DELETE', url: PLAYLIST });
    await until(() => run(c) === null, 1000);
    expect(c.gaps).toBe(0);
  });

  it('sends a run that fails', async () => {
    const f = await withPlaylist({ autoPlay: true, failSource: 'tams+https://gw.test/flows/cam-flow-2' });
    const c = await connect(f);
    await first(c);
    expect((await start(f)).statusCode).toBe(200);
    await shows(c, 'running', 'e1');
    await until(() => run(c) === null && c.state?.playlist === null, 3000);
    expect((await f.app.inject(PLAYLIST)).json()).toMatchObject({ state: 'failed' });
  });

  it('moves the run to the other screen on a Take, and gives it to a client that connects during it', async () => {
    const f = await withPlaylist({ autoPlay: false });
    const c = await connect(f);
    await first(c);
    expect((await start(f)).statusCode).toBe(200);
    await shows(c, 'running', 'e1');
    expect((await post(f, 'pause')).statusCode).toBe(200);
    await shows(c, 'paused', 'e1');
    expect((await first(await connect(f))).state.screens.pgm.playlist).toMatchObject({ playlistId: 'p1', state: 'paused' });
    expect((await f.app.inject({ method: 'POST', url: '/api/v1/replay-sets/g1/take' })).statusCode).toBe(200);
    await until(() => run(c, 'prv')?.playlistId === 'p1' && run(c) === null, 1000);
  });
});
