import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { ReplayHub } from '../lib/replay-hub.js';
import { buildReplayFlow, type PlaybackRequest } from '../lib/replay-flow.js';
import { applyChanges, type ReplayView, type ServerMessage } from '../lib/replay-state.js';
import { StromClient } from '../lib/strom.js';
import type { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import type { Services } from '../services.js';
import { fakeDb } from './fake-db.js';
import { MockStrom } from './mock-strom.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const HTML = 'https://graphics.example.com/renderer';
const tams = { sourceOf: (id: string) => `tams+https://tams.test/flows/${id}`, authMode: 'osc' as const };
const request: PlaybackRequest = { groupId: 'g1', name: 'Cup', srtUri: 'srt://127.0.0.1:5031?mode=caller', members: [{ streamId: 'f1', label: 'Cam A' }] };

type Flow = ReturnType<typeof buildReplayFlow>;
const linksFrom = (flow: Flow, from: string) => flow.links.filter((l) => l.from === from).map((l) => l.to).sort();
const block = (flow: Flow, id: string) => flow.blocks.find((b) => b['id'] === id) as { block_definition_id: string; properties: Record<string, unknown> } | undefined;

describe('the replay flow with graphics', () => {
  it('has nothing for graphics, and is the same flow as before, without a graphic', () => {
    const strip = (f: Flow) => ({ ...f, id: '' });
    const plain = buildReplayFlow(request, tams);
    expect(strip(buildReplayFlow({ ...request, graphics: {} }, tams))).toEqual(strip(plain));
    expect(plain.blocks.map((b) => b['id'])).not.toContain('gfx');
    expect(JSON.stringify(plain)).not.toMatch(/gfx|vision_mixer|html_input/);
    expect(linksFrom(plain, 'sw:pgm_out')).toEqual(['enc_pgm:video_in', 'q_air:sink']);
  });

  it('keys the graphics after the program bus, for the browser and SRT output only', () => {
    const flow = buildReplayFlow({ ...request, graphics: { 1: HTML, 2: PNG } }, tams);
    expect(block(flow, 'gfx')).toMatchObject({ block_definition_id: 'builtin.vision_mixer', properties: {
      num_inputs: 2, num_dsk_inputs: 2, initial_pgm_input: 0, pgm_resolution: '1280x720', pgm_framerate: '25/1', multiview_resolution: '640x360', multiview_framerate: '10/1' } });
    expect(block(flow, 'gfx_dsk1')).toMatchObject({ block_definition_id: 'builtin.html_input', properties: { url: HTML } });
    expect(block(flow, 'gfx_dsk2')!.properties['url']).toMatch(/^data:text\/html/);
    expect(linksFrom(flow, 'sw:pgm_out')).toEqual(['gfx:video_in_0']);
    expect(linksFrom(flow, 'gfx:pgm_out')).toEqual(['enc_pgm:video_in', 'q_air:sink']);
    expect(linksFrom(flow, 'gfx_dsk1:video_out')).toEqual(['gfx:dsk_in_0']);
    expect(linksFrom(flow, 'gfx_dsk2:video_out')).toEqual(['gfx:dsk_in_1']);
    expect(linksFrom(flow, 'gfx:multiview_out')).toEqual(['end_gfx:sink']);
    expect(flow.elements.find((e) => e['id'] === 'end_gfx')).toMatchObject({ element_type: 'fakesink' });
    // Preview, the strip and the sound do not go through it.
    expect(linksFrom(flow, 'sw:prv_out')).toEqual(['enc_prv:video_in']);
    expect(linksFrom(flow, 'sw:strip_out')).toEqual(['enc_strip:video_in']);
    expect(linksFrom(flow, 'sw:audio_pgm_out')).toEqual(['meter_pgm:audio_in']);
  });

  it('puts a graphic that is only on DSK 2 on the second layer', () => {
    const flow = buildReplayFlow({ ...request, graphics: { 2: HTML } }, tams);
    expect(block(flow, 'gfx')!.properties['num_dsk_inputs']).toBe(2);
    expect(block(flow, 'gfx_dsk1')).toBeUndefined();
    expect(linksFrom(flow, 'gfx_dsk2:video_out')).toEqual(['gfx:dsk_in_1']);
  });
});

const open: { mock: MockStrom; app: Awaited<ReturnType<typeof buildServer>> }[] = [];
afterEach(async () => {
  for (const { mock, app } of open.splice(0)) {
    await app.close();
    await mock.close();
  }
});

/** A store with one camera that passes the check. */
const store = {
  host: 'tams.test', isOsc: false, authMode: 'static', sourceOf: tams.sourceOf,
  get: async (path: string) => {
    if (path === '/flows/cam') return { id: 'cam', format: 'urn:x-nmos:format:video', label: 'Cam', essence_parameters: { frame_width: 1280, frame_height: 720 } };
    if (path.startsWith('/flows/cam/segments')) return [{ timerange: `[${Math.floor(Date.now() / 1000) - 60}:0_${Math.floor(Date.now() / 1000)}:0)` }];
    throw new Error(`the store answered 404 for ${path}`);
  },
} as unknown as TamsClient;

async function running() {
  const mock = new MockStrom();
  const strom = new StromClient({ url: await mock.listen(), key: undefined });
  const db = fakeDb();
  const services: Services = { strom, tams: store, startTiming: { timeoutMs: 2000, pollMs: 5 } };
  const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, services);
  open.push({ mock, app });
  const graphic = async (address: string) => (await app.inject({ method: 'POST', url: '/api/v1/graphics', payload: { name: 'g', address } })).json().id as string;
  const set = async (extra: object) => (await app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup', selector: { kind: 'endpoints', flowIds: ['cam'] }, ...extra } })).json().id as string;
  const start = (id: string) => app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${id}/playback`, payload: {} });
  const dsk = (id: string, layer: number, enabled: boolean) => app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${id}/dsk`, payload: { layer, enabled } });
  return { mock, app, db, services, graphic, set, start, dsk };
}

/** What a client of the replay's state socket holds. */
async function follow(hub: ReplayHub, id: string) {
  const client: { state: ReplayView | null } = { state: null };
  const stop = await hub.subscribe(id, (m: ServerMessage) => {
    if (m.type === 'snapshot') client.state = m.state;
    else if (m.type === 'change') client.state = applyChanges(client.state!, m.changes);
  });
  return { client, stop };
}

describe('starting and running a replay with graphics', () => {
  it('starts with both layers off, turns them on and off, and every client sees it', async () => {
    const f = await running();
    // An address that nothing answers at does not stop the start: this API never fetches it.
    const id = await f.set({ dsk1: await f.graphic('https://unreachable.invalid/page') });
    expect((await f.start(id)).statusCode).toBe(200);
    expect(f.mock.dskCalls).toEqual([]);
    const flowId = f.mock.requests.find((r) => r.endsWith('/start'))!.split('/')[3]!;
    const hub = new ReplayHub({ services: f.services, db: f.db });
    const { client, stop } = await follow(hub, id);
    expect(client.state!.graphics).toEqual({ dsk1: { loaded: true, on: false }, dsk2: { loaded: false, on: false } });
    stop();
    hub.close();

    const on = await f.dsk(id, 1, true);
    expect(on.json()).toEqual({ layer: 1, enabled: true });
    expect(f.mock.dskCalls).toEqual([{ flowId, block: 'gfx', dsk: 1, enabled: true }]);
    // Saved with the set, so a hub made later (a restart of this API) knows it.
    const later = new ReplayHub({ services: f.services, db: f.db });
    const after = await follow(later, id);
    expect(after.client.state!.graphics.dsk1).toEqual({ loaded: true, on: true });
    after.stop();
    later.close();

    // A new start of the replay is a new flow: off again.
    expect((await f.start(id)).statusCode).toBe(200);
    const third = new ReplayHub({ services: f.services, db: f.db });
    const restarted = await follow(third, id);
    expect(restarted.client.state!.graphics.dsk1).toEqual({ loaded: true, on: false });
    restarted.stop();
    third.close();
  });

  it('takes the dsk command on the state socket and sends the change to every client', async () => {
    const f = await running();
    const id = await f.set({ dsk2: await f.graphic(HTML) });
    await f.start(id);
    await f.app.listen({ port: 0, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${(f.app.server.address() as { port: number }).port}/api/v1/replay-sets/${id}/ws`;
    const connect = async () => {
      const messages: any[] = [];
      const ws = new WebSocket(url);
      ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
      await vi.waitFor(() => expect(messages.some((m) => m.type === 'snapshot')).toBe(true));
      return { ws, messages };
    };
    const one = await connect();
    const two = await connect();
    one.ws.send(JSON.stringify({ cmd: 'dsk', seq: 1, layer: 2, enabled: true }));
    await vi.waitFor(() => {
      expect(one.messages).toContainEqual(expect.objectContaining({ type: 'ack', seq: 1, result: { layer: 2, enabled: true } }));
      expect(two.messages.flatMap((m) => m.changes ?? [])).toContainEqual({ path: 'graphics.dsk2.on', value: true });
    });
    one.ws.terminate();
    two.ws.terminate();
  });

  it('refuses a layer without a graphic, and a replay that is not running', async () => {
    const f = await running();
    const id = await f.set({ dsk1: await f.graphic(PNG) });
    expect((await f.dsk(id, 1, true)).statusCode).toBe(409);
    await f.start(id);
    const empty = await f.dsk(id, 2, true);
    expect(empty.statusCode).toBe(409);
    expect(empty.json().error).toMatch(/without a graphic on DSK 2/);
    expect((await f.dsk(id, 3, true)).statusCode).toBe(400);
    expect((await f.dsk('rs-none', 1, true)).statusCode).toBe(404);
    expect(f.mock.dskCalls).toEqual([]);
  });

  it('refuses a change of the layers, and a delete of the graphic, while the replay runs', async () => {
    const f = await running();
    const graphic = await f.graphic(PNG);
    const other = await f.graphic(HTML);
    const id = await f.set({ dsk1: graphic });
    await f.start(id);
    const change = await f.app.inject({ method: 'PATCH', url: `/api/v1/replay-sets/${id}`, payload: { dsk1: other } });
    expect(change.statusCode).toBe(409);
    expect(change.json().error).toMatch(/cannot be changed while it runs/);
    // The same values, and other fields, are still accepted.
    expect((await f.app.inject({ method: 'PATCH', url: `/api/v1/replay-sets/${id}`, payload: { dsk1: graphic, name: 'Final' } })).statusCode).toBe(200);
    const del = await f.app.inject({ method: 'DELETE', url: `/api/v1/graphics/${graphic}` });
    expect(del.statusCode).toBe(409);
    expect(del.json().error).toMatch(/in use by the running replay "Final"/);
    expect((await f.app.inject({ method: 'DELETE', url: `/api/v1/graphics/${other}` })).statusCode).toBe(204);
    await f.app.inject({ method: 'DELETE', url: `/api/v1/groups/${id}/playback` });
    expect((await f.app.inject({ method: 'DELETE', url: `/api/v1/graphics/${graphic}` })).statusCode).toBe(204);
  });

  it('refuses a graphic on a Strom without Chromium, and starts a replay without one as before', async () => {
    const f = await running();
    f.mock.chromium = false;
    const withGraphic = await f.set({ dsk1: await f.graphic(PNG) });
    const refused = await f.start(withGraphic);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/without Chromium.*strom-full/);
    expect(f.mock.createdFlows).toEqual([]);
    const plain = await f.set({});
    expect((await f.start(plain)).statusCode).toBe(200);
    expect(f.mock.requests.filter((r) => r.includes('/api/elements/'))).toHaveLength(1);
    expect(JSON.stringify(f.mock.createdFlows[0])).not.toContain('gfx');
  });
});
