import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db, GpuHourDoc } from '../db/index.js';
import { createGpuMeter, GpuMeter, METER_INTERVAL_MS, playingSets, type GpuMeterStateDoc } from '../lib/gpu-meter.js';
import { StromClient } from '../lib/strom.js';
import type { TamsClient } from '../lib/tams.js';
import { startReplayFlow } from '../routes/playback.js';
import { buildServer } from '../server.js';
import { MockStrom } from './mock-strom.js';

// The real goLiveWhenReady polls on real timers for minutes; a start here does not need it.
vi.mock('../lib/replay-live.js', () => ({ goLiveWhenReady: vi.fn(async () => 'sent') }));

/** In-memory nano stand-in: the `_rev` rule, get, and equality selectors with a bookmark. `failHours` makes every write of a `gpu-hour` fail. */
function fakeDb() {
  const map = new Map<string, Record<string, unknown>>();
  const state = { n: 0, failHours: false };
  const err = (statusCode: number) => Object.assign(new Error(String(statusCode)), { statusCode });
  const docs = {
    config: { db: 'test' },
    insert: async (doc: Record<string, unknown>) => {
      if (state.failHours && doc['type'] === 'gpu-hour') throw err(500);
      const cur = map.get(doc['_id'] as string);
      if (cur && cur['_rev'] !== doc['_rev']) throw err(409);
      const rev = `${++state.n}-x`;
      map.set(doc['_id'] as string, { ...doc, _rev: rev });
      return { ok: true, id: doc['_id'], rev };
    },
    get: async (id: string) => {
      const d = map.get(id);
      if (!d) throw err(404);
      return { ...d };
    },
    destroy: async (id: string, rev: string) => {
      const d = map.get(id);
      if (!d) throw err(404);
      if (d['_rev'] !== rev) throw err(409);
      map.delete(id);
      return { ok: true };
    },
    find: async ({ selector, limit = 25, bookmark }: { selector: Record<string, unknown>; limit?: number; bookmark?: string }) => {
      const all = [...map.values()].filter((d) => Object.entries(selector).every(([k, v]) => (typeof v === 'object' && v !== null ? true : d[k] === v)));
      const from = bookmark ? Number(bookmark) : 0;
      return { docs: all.slice(from, from + limit), bookmark: String(from + limit) };
    },
  };
  return { db: { server: { db: { get: async () => ({}) } }, docs } as unknown as Db, map, state };
}

const at = (hhmmss: string) => Date.parse(`2026-10-13T${hhmmss}Z`);
const HOUR = (hh: string) => `2026-10-13T${hh}:00:00.000Z`;
const noTams = { host: 'tams.test', isOsc: false, authMode: 'static', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient;
const opts = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent', gpuPool: 'fra-1', gpuClass: 'shared' };

describe('the GPU meter', () => {
  let mock: MockStrom;
  let strom: StromClient;
  let now = 0;
  /** The clock: the meter's own, and the system's for the routes that read it. */
  const clock = (hhmmss: string) => {
    now = at(hhmmss);
    vi.setSystemTime(now);
  };
  const apps: { close(): Promise<unknown> }[] = [];

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    mock = new MockStrom();
    strom = new StromClient({ url: await mock.listen(), key: undefined });
    clock('10:00:00');
  });
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.close();
    await mock.close();
    vi.useRealTimers();
  });

  const meterOn = (db: Db, extra: Partial<ConstructorParameters<typeof GpuMeter>[0]> = {}) => new GpuMeter({ db, strom, settings: { gpuPool: 'fra-1', gpuClass: 'shared' }, now: () => now, ...extra });
  /** A replay flow of set `id` on the mock: group `a` is `studio-<id>`, group `b` is `studio-<id>-prv`. */
  const replay = (id: string, flowId = `f-${id}`) => {
    mock.addGroup(flowId, `studio-${id}`);
    mock.addGroup(flowId, `studio-${id}-prv`);
    return flowId;
  };
  const buckets = (map: Map<string, Record<string, unknown>>) =>
    Object.fromEntries([...map.values()].filter((d) => d['type'] === 'gpu-hour').map((d) => [`${(d as unknown as GpuHourDoc).resource}@${d['hour']}`, d['seconds']]));
  const serve = async (db: Db, meter: GpuMeter | undefined, services: Record<string, unknown> = {}, config: Record<string, unknown> = opts) => {
    const app = await buildServer(config as never, db, { strom, ...(meter ? { gpuMeter: meter } : {}), ...services } as never);
    apps.push(app);
    return app;
  };
  const metricLine = (text: string, name: string) => text.split('\n').filter((l) => l.startsWith(name + '{'));

  it('counts nothing and never polls Strom when GPU_POOL is unset', async () => {
    const { db, map } = fakeDb();
    replay('s1');
    expect(createGpuMeter({}, db, strom)).toBeUndefined();
    expect(createGpuMeter({ gpuPool: 'fra-1' }, db, undefined)).toBeUndefined();
    const app = await serve(db, undefined, {}, { ...opts, gpuPool: undefined });
    clock('10:30:00');
    expect((await app.inject('/metrics')).body).not.toContain('osc_gpu_seconds_total{');
    expect((await app.inject('/api/v1/usage/gpu')).json().hours).toEqual([]);
    expect(map.size).toBe(0);
    expect(mock.requests.filter((r) => r.endsWith('/api/flows'))).toEqual([]);
  });

  it('finds a set by its group, ignores the -prv group and a flow that is not playing', async () => {
    replay('s1');
    replay('s2');
    mock.flowStates.set('f-s2', 'Paused');
    mock.addGroup('f-old-prv', 'studio-s3-prv'); // the second flow of an older replay: not a set of its own
    const flows = (await strom.request('/api/flows')).body['flows'] as never[];
    expect([...playingSets(flows)]).toEqual([['s1', 'f-s1']]);
  });

  it('writes whole seconds from the first sighting, grows the bucket while the hour is open, and adds the live part to /metrics', async () => {
    const { db, map } = fakeDb();
    replay('s1');
    const meter = meterOn(db);
    const app = await serve(db, meter);
    await meter.tick();
    clock('10:00:40');
    await meter.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 40 });
    expect(map.get(`gpu-hour:${HOUR('10')}:s1`)).toMatchObject({ type: 'gpu-hour', gpuPool: 'fra-1', gpuClass: 'shared' });
    clock('10:01:05'); // 25 s since the last write
    const text = (await app.inject('/metrics')).body;
    expect(metricLine(text, 'osc_gpu_seconds_total')).toEqual(['osc_gpu_seconds_total{tenant="unattributed",resource="s1",gpu_pool="fra-1",gpu_class="shared"} 65']);
    expect(metricLine(text, 'osc_gpu_active')).toEqual(['osc_gpu_active{tenant="unattributed",gpu_pool="fra-1"} 1']);
    // The current hour is never reported.
    expect((await app.inject('/api/v1/usage/gpu')).json().hours).toEqual([]);
  });

  it('writes one closed bucket across an hour boundary and does not report the next hour', async () => {
    const { db, map } = fakeDb();
    replay('s1');
    const meter = meterOn(db);
    const app = await serve(db, meter);
    clock('10:59:40');
    await meter.tick();
    clock('11:00:05');
    await meter.tick();
    clock('11:00:20');
    await meter.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 20, [`s1@${HOUR('11')}`]: 20 });
    const body = (await app.inject('/api/v1/usage/gpu')).json();
    expect(body.settledThrough).toBe(HOUR('11'));
    expect(body.hours).toEqual([{ hour: HOUR('10'), tenantId: 'unattributed', resource: 's1', gpuPool: 'fra-1', gpuClass: 'shared', seconds: 20 }]);
  });

  it('settles a stop through DELETE at the moment of the stop, and a later look adds nothing', async () => {
    const { db, map } = fakeDb();
    replay('s1');
    const meter = meterOn(db);
    const app = await serve(db, meter);
    clock('10:10:00');
    await meter.tick();
    clock('10:10:45');
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/groups/s1/playback' })).statusCode).toBe(200);
    await meter.idle();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 45 });
    expect(meter.active()).toBe(0);
    clock('10:20:00');
    await meter.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 45 });
  });

  it('keeps counting after an API restart with no gap and no double count', async () => {
    const { db, map } = fakeDb();
    replay('s1');
    const first = meterOn(db);
    clock('10:10:00');
    await first.tick();
    clock('10:10:30');
    await first.tick();
    // The API restarts: a new meter over the same store, the flow still playing under the same id.
    const second = meterOn(db);
    clock('10:11:00');
    await second.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 60 });
    expect(second.active()).toBe(1);
    clock('10:11:10');
    await second.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 70 });
  });

  it('settles at the last persisted look when the flow is gone after a restart', async () => {
    const { db, map } = fakeDb();
    const flow = replay('s1');
    const first = meterOn(db);
    clock('10:10:00');
    await first.tick();
    clock('10:10:30');
    await first.tick();
    mock.removeFlow(flow);
    const second = meterOn(db);
    clock('10:40:00');
    await second.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 30 });
    expect(second.active()).toBe(0);
    expect((map.get('gpu-meter-state') as unknown as GpuMeterStateDoc).running).toEqual({});
  });

  it('never counts time from before metering was enabled', async () => {
    const { db, map } = fakeDb();
    replay('s1'); // playing long before the first look
    const meter = meterOn(db);
    clock('10:30:00');
    await meter.tick();
    clock('10:30:40');
    await meter.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 40 });
    // A persisted run older than the enablement is clamped to it.
    const other = fakeDb();
    other.map.set('gpu-meter-state', { _id: 'gpu-meter-state', _rev: '1-x', type: 'gpu-meter-state', enabledAt: '2026-10-13T10:30:00.000Z', running: { s1: { flowId: 'f-s1', countedUntil: '2026-10-13T08:00:00.000Z' } } });
    clock('10:31:00');
    await meterOn(other.db).tick();
    expect(buckets(other.map)).toEqual({ [`s1@${HOUR('10')}`]: 60 });
  });

  it('settles a flow stopped outside the API at its last sighting, and starts a new one when first seen', async () => {
    const { db, map } = fakeDb();
    const gone = replay('s1');
    replay('s2');
    const meter = meterOn(db);
    clock('10:10:00');
    await meter.tick();
    clock('10:10:30');
    await meter.tick();
    mock.removeFlow(gone); // through the Strom proxy, or a Strom restart
    mock.flowStates.set('f-s2', 'Paused'); // stopped, not removed
    clock('10:15:00');
    await meter.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 30, [`s2@${HOUR('10')}`]: 30 });
    expect(meter.active()).toBe(0);
    mock.flowStates.delete('f-s2'); // plays again
    clock('10:20:00');
    await meter.tick();
    clock('10:20:10');
    await meter.tick();
    expect(buckets(map)[`s2@${HOUR('10')}`]).toBe(40); // the paused gap is not counted
  });

  it('keeps the buckets of a set deleted while it runs', async () => {
    const { db, map } = fakeDb();
    const app = await serve(db, undefined, { tams: noTams });
    const id = (await app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup', selector: { kind: 'tags', tags: ['production=p'] } } })).json().id as string;
    replay(id);
    const meter = meterOn(db);
    clock('10:10:00');
    await meter.tick();
    clock('10:10:20');
    await meter.tick();
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/replay-sets/${id}` })).statusCode).toBeLessThan(300);
    expect(map.has(id)).toBe(false);
    mock.removeFlow(`f-${id}`);
    clock('10:11:00');
    await meter.tick();
    expect(buckets(map)).toEqual({ [`${id}@${HOUR('10')}`]: 20 });
  });

  it('pages the closed buckets by the since cursor', async () => {
    const { db } = fakeDb();
    replay('s1');
    const meter = meterOn(db);
    const app = await serve(db, meter);
    clock('09:59:50');
    await meter.tick();
    clock('12:00:10'); // one look sees two hours later: the gap is spread over the hours it spans
    await meter.tick();
    const hours = async (q = '') => (await app.inject(`/api/v1/usage/gpu${q}`)).json().hours.map((h: { hour: string; seconds: number }) => [h.hour, h.seconds]);
    expect(await hours()).toEqual([[HOUR('09'), 10], [HOUR('10'), 3600], [HOUR('11'), 3600]]);
    expect(await hours(`?since=${HOUR('10')}`)).toEqual([[HOUR('11'), 3600]]);
    expect(await hours(`?since=${HOUR('11')}`)).toEqual([]);
  });

  it('adds a stop and a later start in the same hour, within 3600', async () => {
    const { db, map } = fakeDb();
    const meter = meterOn(db);
    const services = { strom, tams: noTams, gpuMeter: meter, startTiming: { timeoutMs: 300, pollMs: 2 } } as never;
    const start = () => startReplayFlow(services, { groupId: 's1', name: 'Cup', tams: noTams, members: [{ streamId: 'cam-1', label: 'A' }] });
    const app = await serve(db, meter);
    clock('10:00:00');
    await start();
    clock('10:20:00');
    await app.inject({ method: 'DELETE', url: '/api/v1/groups/s1/playback' });
    await meter.idle();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 1200 });
    clock('10:30:00');
    await start();
    clock('10:40:00');
    await app.inject({ method: 'DELETE', url: '/api/v1/groups/s1/playback' });
    await meter.idle();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 1800 });
    // The bucket never leaves 0..3600, whatever is added to it.
    clock('10:59:59');
    await start();
    clock('11:00:00');
    await meter.tick();
    expect(Object.values(buckets(map)).every((s) => Number.isInteger(s) && (s as number) >= 0 && (s as number) <= 3600)).toBe(true);
  });

  it('settles the replaced flow when a start replaces a running replay, and counts the new one from when it plays', async () => {
    const { db, map } = fakeDb();
    const meter = meterOn(db);
    const services = { strom, tams: noTams, gpuMeter: meter, startTiming: { timeoutMs: 300, pollMs: 2 } } as never;
    const start = () => startReplayFlow(services, { groupId: 's1', name: 'Cup', tams: noTams, members: [{ streamId: 'cam-1', label: 'A' }] });
    const app = await serve(db, meter);
    clock('10:00:00');
    const first = await start();
    clock('10:10:00');
    const second = await start();
    await meter.idle();
    expect(second.flowId).not.toBe(first.flowId);
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 600 });
    expect(meter.active()).toBe(1);
    clock('10:15:00');
    await app.inject({ method: 'DELETE', url: '/api/v1/groups/s1/playback' });
    await meter.idle();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 900 });
  });

  it('settles a failed start at the moment it takes the flow down', async () => {
    const { db, map } = fakeDb();
    const meter = meterOn(db);
    // The switcher is refused every time; the clock moves 30 s at each call to it, until the start gives up.
    const real = strom.request.bind(strom);
    strom.request = (async (path: string, init?: Parameters<StromClient['request']>[1]) => {
      if (/\/blocks\/sw\//.test(path)) {
        now += 30_000;
        vi.setSystemTime(now);
        if (init?.method === 'PATCH') return { ok: false, status: 500, body: {} };
      }
      return real(path, init);
    }) as StromClient['request'];
    const services = { strom, tams: noTams, gpuMeter: meter, startTiming: { timeoutMs: 60, pollMs: 2 } } as never;
    clock('10:00:00');
    await meter.tick(); // the first look reads the state, which fixes the enablement time before the clock moves
    await expect(startReplayFlow(services, { groupId: 's1', name: 'Cup', tams: noTams, onAir: 'b', members: [{ streamId: 'cam-1', label: 'A' }] })).rejects.toThrow();
    await meter.idle();
    // Counted from the moment the flow was seen playing to the moment it was taken down, and no further.
    expect(now).toBeGreaterThan(at('10:00:00'));
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: (now - at('10:00:00')) / 1000 });
    expect(meter.active()).toBe(0);
  });

  it.each([
    ['never answers', true],
    ['throws', false],
  ])('does not make a stop or a start wait for a store that %s', async (_name, hangsAtFirst) => {
    let hangs = hangsAtFirst;
    const { db } = fakeDb();
    const docs = (db as unknown as { docs: Record<string, unknown> }).docs;
    const hung: ((e: Error) => void)[] = [];
    const broken = () => new Promise<never>((_ok, no) => { if (hangs) hung.push(no); else no(new Error('couch down')); });
    for (const k of ['insert', 'get', 'find']) docs[k] = broken;
    const logs: string[] = [];
    const meter = meterOn(db, { log: (m) => logs.push(m) });
    const services = { strom, tams: noTams, gpuMeter: meter, startTiming: { timeoutMs: 300, pollMs: 2 } } as never;
    const app = await serve(db, meter);
    const started = await Promise.race([startReplayFlow(services, { groupId: 's1', name: 'Cup', tams: noTams, members: [{ streamId: 'cam-1', label: 'A' }] }), new Promise((r) => setTimeout(() => r('slow'), 1000))]);
    expect(started).not.toBe('slow');
    // A start that replaces the running replay is not held either.
    const again = await Promise.race([startReplayFlow(services, { groupId: 's1', name: 'Cup', tams: noTams, members: [{ streamId: 'cam-1', label: 'A' }] }), new Promise((r) => setTimeout(() => r('slow'), 1000))]);
    expect(again).not.toBe('slow');
    const res = await Promise.race([app.inject({ method: 'DELETE', url: '/api/v1/groups/s1/playback' }), new Promise((r) => setTimeout(() => r('slow'), 1000))]);
    expect(res).not.toBe('slow');
    expect((res as { statusCode: number }).statusCode).toBe(200);
    // Let the hung calls end and fail the rest at once, so that closing the app (which waits for the meter) does not.
    hangs = false;
    for (const no of hung) no(new Error('released'));
    await meter.idle();
  });

  it('retries the final seconds of a stop whose write failed', async () => {
    const { db, map, state } = fakeDb();
    replay('s1');
    const meter = meterOn(db);
    clock('10:10:00');
    await meter.tick();
    state.failHours = true;
    clock('10:10:45');
    await meter.stopped('s1');
    expect(buckets(map)).toEqual({});
    expect(meter.active()).toBe(0);
    state.failHours = false;
    mock.removeFlow('f-s1');
    clock('10:12:00');
    await meter.tick();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 45 });
  });

  it('reports settledThrough as the top of the current UTC hour while a replay is playing', async () => {
    const { db } = fakeDb();
    replay('s1');
    const meter = meterOn(db);
    const app = await serve(db, meter);
    clock('10:10:00');
    await meter.tick();
    clock('10:40:00');
    await meter.tick();
    const body = (await app.inject('/api/v1/usage/gpu')).json();
    expect(body.settledThrough).toBe(HOUR('10'));
    expect(body.hours).toEqual([]);
  });

  it('settles the closed hour at a look aligned to the top of the hour', async () => {
    const { db, map } = fakeDb();
    replay('s1');
    const meter = meterOn(db, { intervalMs: 3_600_000 * 24 });
    // Capture the timers the meter sets; the clock is injected, so nothing waits.
    const timers: { fn: () => void; ms: number }[] = [];
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      timers.push({ fn, ms: ms ?? 0 });
      return { unref: () => undefined, hasRef: () => false } as unknown as NodeJS.Timeout;
    }) as never);
    clock('10:59:30');
    await meter.start();
    spy.mockRestore();
    // 30 s to the boundary, plus the moment after it.
    expect(timers.map((t) => t.ms)).toEqual([31_000]);
    clock('11:00:01');
    timers[0]!.fn();
    await meter.stop();
    expect(buckets(map)).toEqual({ [`s1@${HOUR('10')}`]: 30, [`s1@${HOUR('11')}`]: 1 });
    const app = await serve(db, undefined);
    const body = (await app.inject('/api/v1/usage/gpu')).json();
    expect(body.hours.map((h: { hour: string; seconds: number }) => [h.hour, h.seconds])).toEqual([[HOUR('10'), 30]]);
  });

  it('keeps its timer from holding the process, and clears it when the app closes', async () => {
    const { db } = fakeDb();
    const meter = meterOn(db, { intervalMs: METER_INTERVAL_MS });
    const app = await serve(db, meter);
    await meter.start();
    const timer = (meter as unknown as { timer: NodeJS.Timeout }).timer;
    expect(timer.hasRef()).toBe(false);
    expect((meter as unknown as { boundaryTimer: NodeJS.Timeout }).boundaryTimer.hasRef()).toBe(false);
    await app.close();
    expect((meter as unknown as { timer?: NodeJS.Timeout }).timer).toBeUndefined();
    expect((meter as unknown as { boundaryTimer?: NodeJS.Timeout }).boundaryTimer).toBeUndefined();
  });
});
