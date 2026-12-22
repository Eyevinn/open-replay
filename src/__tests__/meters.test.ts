import { afterEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { meterFeed, programLevel, StromEvents, type MeterFrame } from '../lib/strom-events.js';
import { StromClient } from '../lib/strom.js';
import { buildServer } from '../server.js';
import { MockStrom } from './mock-strom.js';

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const meter = (flow: string, peak: number[], element = 'meter_pgm') => ({ type: 'MeterData', data: { flow_id: flow, element_id: element, rms: peak.map((p) => p - 6), peak, decay: peak } });

let mock: MockStrom;
let events: StromEvents;
afterEach(async () => {
  await mock?.close();
});

async function setup(key = 'secret-key') {
  mock = new MockStrom();
  const url = await mock.listen();
  const strom = new StromClient({ url, key });
  events = new StromEvents(strom, 50);
  return { strom, url };
}

describe('programLevel', () => {
  it('reads the meter of the flow, floors silence, and ignores the rest', () => {
    expect(programLevel(meter('f1', [-3.5, -4]), 'f1', 'meter_pgm')).toEqual({ peak: [-3.5, -4], rms: [-9.5, -10] });
    expect(programLevel({ type: 'MeterData', data: { flow_id: 'f1', element_id: 'meter_pgm', rms: [null, -200], peak: [-1e9, 'x'] } }, 'f1', 'meter_pgm')).toEqual({ peak: [-120, -120], rms: [-120, -120] });
    expect(programLevel(meter('f2', [-3]), 'f1', 'meter_pgm')).toBeNull();
    // The preview bus has its own meter block on the same flow.
    expect(programLevel(meter('f1', [-3], 'meter_prv'), 'f1', 'meter_pgm')).toBeNull();
    expect(programLevel(meter('f1', [-3], 'meter_prv'), 'f1', 'meter_prv')).toEqual({ peak: [-3], rms: [-9] });
    expect(programLevel(meter('f1', [-3], 'other'), 'f1', 'meter_pgm')).toBeNull();
    expect(programLevel({ type: 'flow_started', data: { flow_id: 'f1' } }, 'f1', 'meter_pgm')).toBeNull();
    expect(programLevel({ type: 'MeterData', data: { flow_id: 'f1', element_id: 'meter_pgm', rms: [], peak: [] } }, 'f1', 'meter_pgm')).toBeNull();
  });
});

describe('StromEvents', () => {
  it('opens one socket for any number of listeners, with the key, and closes with the last', async () => {
    await setup();
    const a: unknown[] = [];
    const b: unknown[] = [];
    const offA = events.subscribe((e) => a.push(e));
    const offB = events.subscribe((e) => b.push(e));
    await until(() => mock.eventSockets.size === 1);
    expect(mock.eventAuth).toEqual(['Bearer secret-key']);
    mock.sendEvent({ type: 'x' });
    await until(() => a.length === 1 && b.length === 1);
    offA();
    expect(events.connected).toBe(true);
    offB();
    expect(events.connected).toBe(false);
    await until(() => mock.eventSockets.size === 0);
  });

  it('ignores frames that are not JSON events', async () => {
    await setup();
    const got: unknown[] = [];
    const off = events.subscribe((e) => got.push(e));
    await until(() => mock.eventSockets.size === 1);
    for (const s of mock.eventSockets) s.send('not json');
    mock.sendEvent({ nothing: true });
    mock.sendEvent({ type: 'ok' });
    await until(() => got.length === 1);
    expect(got).toEqual([{ type: 'ok' }]);
    off();
  });

  it('reconnects after the socket drops, while someone listens', async () => {
    await setup();
    const got: string[] = [];
    const off = events.subscribe((e) => got.push(e.type));
    await until(() => mock.eventSockets.size === 1);
    mock.dropEventSockets();
    await until(() => mock.eventAuth.length === 2 && mock.eventSockets.size === 1);
    mock.sendEvent({ type: 'again' });
    await until(() => got.includes('again'));
    off();
  });

  it('does not reconnect once the last listener is gone', async () => {
    await setup();
    const off = events.subscribe(() => {});
    await until(() => mock.eventSockets.size === 1);
    off();
    await new Promise((r) => setTimeout(r, 150));
    expect(mock.eventAuth).toHaveLength(1);
  });
});

describe('meterFeed', () => {
  it('keeps only the meters of the replay flow (the program bus is PGM, the preview bus PRV) and sends the latest of each, throttled', async () => {
    await setup();
    const frames: MeterFrame[] = [];
    const stop = meterFeed(events, 'f1', ['pgm', 'prv'], (f) => frames.push(f), 60);
    await until(() => mock.eventSockets.size === 1);
    mock.sendEvent(meter('f-other', [-1, -1]));
    mock.sendEvent(meter('f1', [-30, -31]));
    mock.sendEvent(meter('f1', [-20, -21]));
    mock.sendEvent(meter('f1', [-10, -11], 'meter_prv'));
    await until(() => frames.length >= 1);
    expect(frames[0]).toEqual({ pgm: { peak: [-20, -21], rms: [-26, -27] }, prv: { peak: [-10, -11], rms: [-16, -17] } });
    expect(JSON.stringify(frames)).not.toContain('f-other');
    const n = frames.length;
    await new Promise((r) => setTimeout(r, 200));
    expect(frames).toHaveLength(n); // nothing new: nothing sent
    stop();
    expect(events.connected).toBe(false);
  });

  it('in track mode sends the number of tracks at once, then each track\'s level at its own place (#271)', async () => {
    await setup();
    const frames: MeterFrame[] = [];
    const stop = meterFeed(events, 'f1', ['pgm', 'prv'], (f) => frames.push(JSON.parse(JSON.stringify(f)) as MeterFrame), 20, { pgm: 3, prv: 3 });
    expect(frames).toEqual([{ tracks: { pgm: [null, null, null], prv: [null, null, null] } }]);
    await until(() => mock.eventSockets.size === 1);
    mock.sendEvent(meter('f-other', [-1], 'meter_pgm_0'));
    mock.sendEvent(meter('f1', [-7], 'meter_pgm_3')); // no such track
    mock.sendEvent(meter('f1', [-9], 'meter_pgm_2'));
    await until(() => frames.length >= 2);
    expect(frames[1]).toEqual({ tracks: { pgm: [null, null, { peak: [-9], rms: [-15] }], prv: [null, null, null] } });
    stop();
  });

  it('sends no screen that the flow has no meter for', async () => {
    await setup();
    const frames: MeterFrame[] = [];
    const stop = meterFeed(events, 'f1', ['pgm'], (f) => frames.push(f), 20);
    await until(() => mock.eventSockets.size === 1);
    mock.sendEvent(meter('f1', [-5, -5], 'meter_prv'));
    mock.sendEvent(meter('f1', [-8, -8]));
    await until(() => frames.length >= 1);
    expect(Object.keys(frames[0]!)).toEqual(['pgm']);
    stop();
  });
});

describe('GET /groups/:groupId/meters', () => {
  const db = { server: { db: { get: async () => ({}) } }, docs: { config: { db: 'test' } } } as unknown as Db;
  const base = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };

  async function serve(withMeters: boolean) {
    const { strom } = await setup();
    mock.addGroup('f-g1', 'studio-g1');
    mock.addGroup('f-g1', 'studio-g1-prv');
    mock.addGroup('f-else', 'studio-g2');
    if (withMeters) for (const f of ['f-g1', 'f-else']) mock.meterFlows.add(f);
    const app = await buildServer(base, db, { strom, stromEvents: events });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    return { app, url };
  }

  it('streams the replay\'s two program meters as server-sent events, and nothing from another replay', async () => {
    const { app, url } = await serve(true);
    const ctl = new AbortController();
    const res = await fetch(`${url}/api/v1/groups/g1/meters`, { signal: ctl.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    await until(() => mock.eventSockets.size === 1);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    const send = setInterval(() => {
      mock.sendEvent(meter('f-g1', [-12, -13]));
      mock.sendEvent(meter('f-g1', [-40, -41], 'meter_prv'));
      mock.sendEvent(meter('f-else', [-1, -1]));
    }, 20);
    while (!text.includes('"prv"')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
    clearInterval(send);
    const data = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    const last = data[data.length - 1];
    expect(last).toEqual({ pgm: { peak: [-12, -13], rms: [-18, -19] }, prv: { peak: [-40, -41], rms: [-46, -47] } });
    ctl.abort();
    await until(() => events.listenerCount === 0);
    await app.close();
  });

  it('says how many tracks a flow in track mode has (#271)', async () => {
    const { app, url } = await serve(true);
    mock.meterTracks = 2;
    const ctl = new AbortController();
    const res = await fetch(`${url}/api/v1/groups/g1/meters`, { signal: ctl.signal });
    const reader = res.body!.getReader();
    let text = '';
    while (!text.includes('data: ')) text += new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(/^data: (.*)$/m.exec(text)![1]!)).toEqual({ tracks: { pgm: [null, null], prv: [null, null] } });
    ctl.abort();
    await until(() => events.listenerCount === 0);
    await app.close();
  });

  it('answers the PRV group id with the same replay\'s meters', async () => {
    const { app, url } = await serve(true);
    const ctl = new AbortController();
    const res = await fetch(`${url}/api/v1/groups/g1-prv/meters`, { signal: ctl.signal });
    expect(res.status).toBe(200);
    ctl.abort();
    await app.close();
  });

  it('answers 404 for a replay whose flows have no meter, and 503 without Strom', async () => {
    const { app, url } = await serve(false);
    expect((await fetch(`${url}/api/v1/groups/g1/meters`)).status).toBe(404);
    expect(events.listenerCount).toBe(0);
    await app.close();
    const bare = await buildServer(base, db, {});
    expect((await bare.inject('/api/v1/groups/g1/meters')).statusCode).toBe(503);
  });
});
