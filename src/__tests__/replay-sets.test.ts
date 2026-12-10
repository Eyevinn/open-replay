import { describe, expect, it, vi } from 'vitest';
import { goLiveWhenReady } from '../lib/replay-live.js';
import type { Db } from '../db/index.js';
import { checkCameras, checkSet, resolveCameras, STALE_AFTER_MS, type StoreReader } from '../lib/replay-set.js';
import type { StromClient } from '../lib/strom.js';
import type { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';

// The real goLiveWhenReady, watched: a test reads the margin it was given.
vi.mock('../lib/replay-live.js', async (orig) => {
  const m = await orig<typeof import('../lib/replay-live.js')>();
  return { ...m, goLiveWhenReady: vi.fn(m.goLiveWhenReady) };
});

// ---- a TAMS store as a map of path -> answer; a path that is not in it answers 404, a value that is an Error is thrown ----

const store = (answers: Record<string, unknown>): StoreReader & { host: string; isOsc: boolean; authMode: string; sourceOf(id: string): string; calls: string[] } => {
  const calls: string[] = [];
  return {
    host: 'tams.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://tams.test/flows/${id}`,
    calls,
    get: async <T,>(path: string): Promise<T> => {
      calls.push(path);
      if (!(path in answers)) throw new Error(`the store answered 404 for ${path}`);
      const a = answers[path];
      if (a instanceof Error) throw a;
      return a as T;
    },
  };
};

const NOW = Date.parse('2026-11-30T14:00:00Z');
/** `[<start>:0_<end>:0)` for a segment that ends `agoMs` before NOW. */
const seg = (agoMs: number) => [{ timerange: `[${Math.floor((NOW - agoMs - 1000) / 1000)}:0_${Math.floor((NOW - agoMs) / 1000)}:0)` }];

const PRODUCTION = 'prod-1';
/** A camera as Open Live records it: a multi-flow tagged with the production, the pad and the source name, plus its members. */
const multi = (id: string, pad: number, name: string) => ({
  id, format: 'urn:x-nmos:format:multi', label: name, tags: { production: PRODUCTION, angle: `video_in_${pad}`, source_name: name },
  flow_collection: [{ id: `${id}-v`, role: 'video' }, { id: `${id}-a`, role: 'audio-0' }],
});
const member = (id: string, w: number, h: number) => ({ id: `${id}-v`, format: 'urn:x-nmos:format:video', essence_parameters: { frame_width: w, frame_height: h } });

/** Two cameras of one production, in the wrong order, 1280x720 both and recording up to now. */
const twoCameras = () => store({
  [`/flows?tag.production=${PRODUCTION}`]: [multi('f-b', 1, 'Cam B'), multi('f-a', 0, 'Cam A')],
  '/flows/f-a': multi('f-a', 0, 'Cam A'), '/flows/f-b': multi('f-b', 1, 'Cam B'),
  '/flows/f-a-v': member('f-a', 1280, 720), '/flows/f-b-v': member('f-b', 1280, 720),
  '/flows/f-a/segments?limit=1&reverse_order=true': seg(2000), '/flows/f-b/segments?limit=1&reverse_order=true': seg(2000),
});

const productionSet = { selector: { kind: 'tags' as const, tags: [`production=${PRODUCTION}`] }, cameras: {} };

describe('resolveCameras', () => {
  it('finds a production by its tag, in pad order, named by the source, and leaves the members out', async () => {
    const s = store({
      [`/flows?tag.production=${PRODUCTION}`]: [multi('f-b', 1, 'Cam B'), multi('f-a', 0, 'Cam A'), { id: 'f-a-v', format: 'urn:x-nmos:format:video', tags: { production: PRODUCTION } }],
    });
    const { cameras, problems } = await resolveCameras(s, productionSet);
    expect(problems).toEqual([]);
    expect(cameras.map((c) => [c.key, c.label, c.flowId])).toEqual([['video_in_0', 'Cam A', 'f-a'], ['video_in_1', 'Cam B', 'f-b']]);
  });

  it('puts the operator\'s label on a camera, by its key', async () => {
    const { cameras } = await resolveCameras(twoCameras(), { ...productionSet, cameras: { video_in_1: { label: 'Goal line' } } });
    expect(cameras.map((c) => c.label)).toEqual(['Cam A', 'Goal line']);
  });

  it('asks the gateway for a tag as key and value', async () => {
    const s = store({ '/flows?tag.replay_group=Cup%20final': [{ id: 'x', format: 'urn:x-nmos:format:video', label: 'Wide' }] });
    const { cameras } = await resolveCameras(s, { selector: { kind: 'tags', tags: ['replay_group=Cup final'] }, cameras: {} });
    expect(s.calls).toEqual(['/flows?tag.replay_group=Cup%20final']);
    expect(cameras.map((c) => [c.key, c.label])).toEqual([['x', 'Wide']]);
  });

  it('sends every tag to the gateway, and escapes the dots in a tag name (ADR-0008)', async () => {
    const s = store({ '/flows?tag.openlive-production=p1&tag.a%5C.b=iso': [{ id: 'x', format: 'urn:x-nmos:format:video', label: 'Wide' }] });
    const { cameras } = await resolveCameras(s, { selector: { kind: 'tags', tags: ['openlive-production=p1', 'a.b=iso'] }, cameras: {} });
    expect(s.calls).toEqual(['/flows?tag.openlive-production=p1&tag.a%5C.b=iso']);
    expect(cameras).toHaveLength(1);
  });

  it('keys Open Live captured sources by openlive-source and orders them by openlive-input', async () => {
    const iso = (id: string, source: string, input: string, name: string) => ({ id, format: 'urn:x-nmos:format:multi', label: name, tags: { 'openlive-source': source, 'openlive-input': input, 'openlive-role': 'iso' } });
    const s = store({ '/flows?tag.openlive-production=p1&tag.openlive-role=iso': [iso('f3', 'src-c', '10', 'Zed'), iso('f1', 'src-a', '2', 'Mid'), iso('f2', 'src-b', '1', 'Alpha')] });
    const { cameras } = await resolveCameras(s, { selector: { kind: 'tags', tags: ['openlive-production=p1', 'openlive-role=iso'] }, cameras: {} });
    expect(cameras.map((c) => [c.key, c.label])).toEqual([['src-b', 'Alpha'], ['src-a', 'Mid'], ['src-c', 'Zed']]);
  });

  it('falls back to label order when one camera has no openlive-input', async () => {
    const f = (id: string, label: string, input?: string) => ({ id, format: 'urn:x-nmos:format:video', label, tags: input ? { 'openlive-input': input } : {} });
    const s = store({ '/flows?tag.g=1': [f('a', 'B', '1'), f('b', 'A')] });
    const { cameras } = await resolveCameras(s, { selector: { kind: 'tags', tags: ['g=1'] }, cameras: {} });
    expect(cameras.map((c) => c.label)).toEqual(['A', 'B']);
  });

  it('takes the flow with the newest footage when two recordings have one key', async () => {
    const s = store({
      [`/flows?tag.production=${PRODUCTION}`]: [multi('old', 0, 'Cam A'), multi('new', 0, 'Cam A')],
      '/flows/old/segments?limit=1&reverse_order=true': seg(3_600_000), '/flows/new/segments?limit=1&reverse_order=true': seg(1000),
    });
    const { cameras } = await resolveCameras(s, productionSet);
    expect(cameras.map((c) => c.flowId)).toEqual(['new']);
  });

  it('names a camera it cannot read, so the check can say why', async () => {
    const s = store({ '/flows/gone': new Error('the store answered 404 for /flows/gone'), '/flows/down': new Error('the store answered 502 for /flows/down'), '/flows/ok': multi('ok', 0, 'Cam A') });
    const { cameras } = await resolveCameras(s, { selector: { kind: 'endpoints', flowIds: ['gone', 'down', 'ok'] }, cameras: {} });
    expect(cameras.map((c) => c.missing)).toEqual(expect.arrayContaining(['not_found', 'gateway_unreachable', undefined]));
  });

  it('reports a set that finds nothing, and one with too many cameras', async () => {
    expect((await resolveCameras(store({ [`/flows?tag.production=${PRODUCTION}`]: [] }), productionSet)).problems).toEqual(['No stream in the store carries this tag.']);
    const flows = Array.from({ length: 15 }, (_, i) => multi(`f${i}`, i, `Cam ${i}`));
    const { problems } = await resolveCameras(store({ [`/flows?tag.production=${PRODUCTION}`]: flows }), productionSet);
    expect(problems[0]).toMatch(/at most 10 cameras; this set has 15/);
  });
});

/** A camera whose footage runs from `fromAgoMs` to `toAgoMs` before NOW, at 1280x720. */
const spanned = (id: string, fromAgoMs: number, toAgoMs: number, tags: Record<string, string> = {}) => ({
  [`/flows/${id}`]: { id, format: 'urn:x-nmos:format:video', label: id, tags, essence_parameters: { frame_width: 1280, frame_height: 720 } },
  [`/flows/${id}/segments?limit=1`]: [{ timerange: `[${Math.floor((NOW - fromAgoMs) / 1000)}:0_${Math.floor((NOW - fromAgoMs) / 1000) + 1}:0)` }],
  [`/flows/${id}/segments?limit=1&reverse_order=true`]: seg(toAgoMs),
});

describe('streams named one by one', () => {
  it('gives a second stream with the same camera key a key of its own', async () => {
    const s = store({ ...spanned('aaaaaaaa-1', 60_000, 1000, { angle: 'video_in_0' }), ...spanned('bbbbbbbb-2', 60_000, 1000, { angle: 'video_in_0' }) });
    const { cameras } = await resolveCameras(s, { selector: { kind: 'endpoints', flowIds: ['aaaaaaaa-1', 'bbbbbbbb-2'] }, cameras: {} });
    expect(cameras.map((c) => c.key)).toEqual(['video_in_0', 'video_in_0~bbbbbbbb']);
  });
});

describe('the overlap of the cameras', () => {
  const sets = (...ids: string[]) => ({ selector: { kind: 'endpoints' as const, flowIds: ids }, cameras: {} });

  it('reports how long every camera has footage for', async () => {
    const s = store({ ...spanned('a', 600_000, 1000), ...spanned('b', 300_000, 60_000) });
    const { report } = await checkSet(s, sets('a', 'b'), NOW);
    expect(report.overlapMs).toBe(240_000);
    expect(report.problems).toEqual([]);
  });

  it('refuses streams recorded at different times', async () => {
    const s = store({ ...spanned('a', 7_200_000, 3_600_000), ...spanned('b', 600_000, 1000) });
    const { report } = await checkSet(s, sets('a', 'b'), NOW);
    expect(report.ok).toBe(false);
    expect(report.overlapMs).toBe(0);
    expect(report.problems[0]).toMatch(/not recorded at the same time/);
  });

  it('says nothing about overlap for one camera, or when the store does not give the first segment', async () => {
    expect((await checkSet(store(spanned('a', 600_000, 1000)), sets('a'), NOW)).report.overlapMs).toBeUndefined();
    const { report } = await checkSet(twoCameras(), productionSet, NOW);
    expect(report.overlapMs).toBeUndefined();
  });
});

describe('checkCameras', () => {
  const run = async (s: StoreReader) => checkCameras(s, await resolveCameras(s, productionSet), NOW);

  it('passes cameras that exist, hold video and footage', async () => {
    const report = await run(twoCameras());
    expect(report.ok).toBe(true);
    expect(report.cameras.map((c) => [c.key, c.ok, c.width, c.height])).toEqual([['video_in_0', true, 1280, 720], ['video_in_1', true, 1280, 720]]);
  });

  it('passes cameras of different sizes and reports each size', async () => {
    const s = twoCameras();
    const orig = s.get;
    s.get = (async (p: string) => (p === '/flows/f-b-v' ? member('f-b', 640, 360) : orig(p))) as typeof s.get;
    const report = await run(s);
    expect(report.ok).toBe(true);
    expect(report.cameras.map((c) => [c.key, c.ok, c.width, c.height])).toEqual([['video_in_0', true, 1280, 720], ['video_in_1', true, 640, 360]]);
  });

  it('refuses a camera with no recording', async () => {
    const s = twoCameras();
    const orig = s.get;
    s.get = (async (p: string) => (p === '/flows/f-b/segments?limit=1&reverse_order=true' ? [] : orig(p))) as typeof s.get;
    expect((await run(s)).cameras[1]).toMatchObject({ ok: false, reason: 'no_footage' });
  });

  it('refuses a multi-flow with no video member', async () => {
    const s = twoCameras();
    const orig = s.get;
    s.get = (async (p: string) => (p === '/flows/f-b' ? { ...multi('f-b', 1, 'Cam B'), flow_collection: [{ id: 'f-b-a', role: 'audio-0' }] } : orig(p))) as typeof s.get;
    expect((await run(s)).cameras[1]).toMatchObject({ ok: false, reason: 'no_video' });
  });

  it('says a gateway failure is the gateway, not the camera', async () => {
    const s = twoCameras();
    const orig = s.get;
    s.get = (async (p: string) => (p === '/flows/f-a/segments?limit=1&reverse_order=true' ? Promise.reject(new Error('the store answered 502 for x')) : orig(p))) as typeof s.get;
    expect((await run(s)).cameras[0]).toMatchObject({ ok: false, reason: 'gateway_unreachable' });
  });

  it('marks a camera that stopped long ago as stale, but does not refuse it', async () => {
    const s = twoCameras();
    const orig = s.get;
    s.get = (async (p: string) => (p === '/flows/f-b/segments?limit=1&reverse_order=true' ? seg(2000 + STALE_AFTER_MS + 5000) : orig(p))) as typeof s.get;
    const report = await run(s);
    expect(report.ok).toBe(true);
    expect(report.cameras[1]).toMatchObject({ ok: true, stale: true });
    expect(report.cameras[0]!.stale).toBeUndefined();
  });

  it('is not ok when the set found no camera', async () => {
    const report = await checkCameras(store({}), { cameras: [], problems: ['No stream in the store carries this tag.'] }, NOW);
    expect(report).toMatchObject({ ok: false, cameras: [] });
  });
});

// ---- the routes ----

function fakeDb(): Db {
  const docsMap = new Map<string, Record<string, unknown>>();
  let n = 0;
  const err = (statusCode: number) => Object.assign(new Error(String(statusCode)), { statusCode });
  const docs = {
    config: { db: 'test' },
    insert: async (doc: Record<string, unknown>) => {
      const cur = docsMap.get(doc['_id'] as string);
      if (cur && cur['_rev'] !== doc['_rev']) throw err(409);
      const rev = `${++n}-x`;
      docsMap.set(doc['_id'] as string, { ...doc, _rev: rev });
      return { ok: true, id: doc['_id'], rev };
    },
    get: async (id: string) => {
      const d = docsMap.get(id);
      if (!d) throw err(404);
      return { ...d };
    },
    destroy: async (id: string, rev: string) => {
      const d = docsMap.get(id);
      if (!d) throw err(404);
      if (d['_rev'] !== rev) throw err(409);
      docsMap.delete(id);
      return { ok: true };
    },
    find: async ({ selector }: { selector: Record<string, unknown> }) => ({
      docs: [...docsMap.values()].filter((d) => Object.entries(selector).every(([k, v]) => (typeof v === 'object' && v !== null ? true : d[k] === v))),
    }),
  };
  return { server: { db: { get: async () => ({}) } }, docs } as unknown as Db;
}

const base = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };
const SRT = 'srt://127.0.0.1:5030?mode=caller';

/** What `fakeStrom` can be told to do. */
interface FakeOptions {
  /** The first n calls that set a bus `program` answer 200 and change nothing, as Strom did right after a start (spike, 2026-12-10). */
  ignoreBusPatches?: number;
  /** Report the flow as `Paused` for this many flow lists, then `Playing`. */
  pausedLists?: number;
  /** Never reaches Playing. */
  neverPlaying?: boolean;
  /** The buses start on 0 and 1 whatever they were built with, as if a property set before the flow plays were lost. */
  forgetsBuild?: boolean;
}

/** A Strom that records what it is asked, answers a flow list from what was created, keeps the two buses' programs, and reports a moving group so the live call ends at once. */
function fakeStrom(opts: FakeOptions = {}) {
  const calls: { path: string; method: string; json?: unknown }[] = [];
  const created: { id: string; blocks: unknown[] }[] = [];
  const buses: Record<string, number> = { busP: 0, busV: 1 };
  const state = { ignore: opts.ignoreBusPatches ?? 0, paused: opts.pausedLists ?? 0, inFlight: 0, maxInFlight: 0, failBus: null as null | { bus: string; times: number } };
  const strom = {
    url: 'http://strom.test',
    authHeaders: {},
    request: async (path: string, init?: { method?: string; json?: unknown }) => {
      const method = init?.method ?? 'GET';
      calls.push({ path, method, json: init?.json });
      if (path === '/api/flows' && method === 'POST') {
        const id = `flow-${calls.filter((c) => c.path === '/api/flows' && c.method === 'POST').length}`;
        const flow = init!.json as { blocks: { id: string; properties: Record<string, unknown> }[] };
        created.push({ id, blocks: flow.blocks });
        // A flow starts with the programs it was built with.
        for (const bus of ['busP', 'busV']) buses[bus] = opts.forgetsBuild ? (bus === 'busP' ? 0 : 1) : ((flow.blocks.find((b) => b.id === bus)?.properties['program'] as number | undefined) ?? buses[bus]!);
        return { ok: true, status: 200, body: { flow: { id } } };
      }
      if (path === '/api/flows') {
        const playing = !opts.neverPlaying && state.paused-- <= 0;
        return { ok: true, status: 200, body: { flows: created.map((f) => ({ id: f.id, gst_state: playing ? 'Playing' : 'Paused', blocks: f.blocks })) } };
      }
      const del = /^\/api\/flows\/([^/]+)$/.exec(path);
      if (del && method === 'DELETE') {
        const at = created.findIndex((f) => f.id === del[1]);
        if (at >= 0) created.splice(at, 1);
        return { ok: true, status: 200, body: {} };
      }
      const bus = /\/blocks\/(busP|busV)\/properties$/.exec(path);
      if (bus) {
        if (method === 'PATCH') {
          state.inFlight++;
          state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
          await new Promise((r) => setTimeout(r, 5));
          state.inFlight--;
          if (state.failBus?.bus === bus[1] && state.failBus.times > 0) {
            state.failBus.times--;
            return { ok: false, status: 500, body: { error: 'refused' } };
          }
          if (state.ignore > 0) state.ignore--;
          else buses[bus[1]!] = (init!.json as { properties: { program: number } }).properties.program;
          return { ok: true, status: 200, body: {} };
        }
        return { ok: true, status: 200, body: { block_id: bus[1], properties: { program: buses[bus[1]!] } } };
      }
      if (path.endsWith('/strip-layout')) return { ok: true, status: 200, body: { width: 960, height: 270, columns: 2, rows: 1, tiles: [0, 1].map((i) => ({ input: i, x: i * 480, y: 0, width: 480, height: 270 })) } };
      return { ok: true, status: 200, body: { program_input: 0, preview_input: 1, properties: { program: 0 }, range: { start: { t: '1' }, live_edge: { t: '9' } }, motion: { speed: 1, live: true, cursor: { at: { t: '5' } } } } };
    },
  } as unknown as StromClient;
  return { strom, calls, buses, state, created };
}

const services = (tams: StoreReader & { host: string }, extra: object = {}) => ({ tams: tams as unknown as TamsClient, ...extra });
const create = (app: Awaited<ReturnType<typeof buildServer>>, selector: object = { kind: 'tags', tags: [`production=${PRODUCTION}`] }) =>
  app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup final', selector } });

describe('replay set routes', () => {
  it('answers 503 without a store', async () => {
    const app = await buildServer(base, fakeDb(), {});
    expect((await create(app)).statusCode).toBe(503);
    expect((await app.inject({ method: 'POST', url: '/api/v1/replay-sets/resolve', payload: { selector: { kind: 'tags', tags: ['a=b'] } } })).statusCode).toBe(503);
  });

  it('stores a set under an rs- id with the gateway, and edits, lists and deletes it', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    const res = await create(app);
    expect(res.statusCode).toBe(201);
    const set = res.json();
    expect(set).toMatchObject({ name: 'Cup final', gateway: 'tams.test', selector: { kind: 'tags', tags: [`production=${PRODUCTION}`] }, cameras: {} });
    expect(set.id).toMatch(/^rs-[0-9a-f]{8}$/);
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/replay-sets/${set.id}`, payload: { name: 'Final', cameras: { video_in_0: { label: 'Wide', offsetMs: 120 } }, selector: { kind: 'tags', tags: ['x=y'] } } });
    expect(patched.json()).toMatchObject({ name: 'Final', selector: { kind: 'tags', tags: ['x=y'] }, cameras: { video_in_0: { label: 'Wide', offsetMs: 120 } } });
    expect((await app.inject('/api/v1/replay-sets')).json()).toHaveLength(1);
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/replay-sets/${set.id}`, payload: { name: 'x', rev: 'stale' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/replay-sets/${set.id}` })).statusCode).toBe(204);
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).statusCode).toBe(404);
  });

  it('rejects a selector with a malformed tag, no endpoints, or more than 14 endpoints', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    expect((await create(app, { kind: 'tags', tags: ['no equals sign'] })).statusCode).toBe(400);
    expect((await create(app, { kind: 'endpoints', flowIds: [] })).statusCode).toBe(400);
    expect((await create(app, { kind: 'endpoints', flowIds: Array.from({ length: 15 }, (_, i) => `f${i}`) })).statusCode).toBe(400);
  });

  it('resolves a selector or a stored set without starting anything', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    const tried = await app.inject({ method: 'POST', url: '/api/v1/replay-sets/resolve', payload: { selector: { kind: 'tags', tags: [`production=${PRODUCTION}`] } } });
    expect(tried.json()).toMatchObject({ ok: true, cameras: [{ key: 'video_in_0' }, { key: 'video_in_1' }] });
    const set = (await create(app)).json();
    const checked = await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/resolve` });
    expect(checked.json()).toMatchObject({ ok: true, problems: [] });
    expect((await app.inject({ method: 'POST', url: '/api/v1/replay-sets/rs-nope/resolve' })).statusCode).toBe(404);
  });

  it('answers 502 when the store cannot list the flows', async () => {
    const app = await buildServer(base, fakeDb(), services(store({ [`/flows?tag.production=${PRODUCTION}`]: new Error('the store answered 500 for x') })));
    const res = await app.inject({ method: 'POST', url: '/api/v1/replay-sets/resolve', payload: { selector: { kind: 'tags', tags: [`production=${PRODUCTION}`] } } });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/store could not be read/);
  });

  it('reads a set saved with an Open Live production as the tag selector it always was, and no longer takes one', async () => {
    const db = fakeDb();
    await (db.docs as unknown as { insert: (d: object) => Promise<unknown> }).insert({ _id: 'rs-old', type: 'replay-set', name: 'Old', gateway: 'tams.test', selector: { kind: 'production', productionId: PRODUCTION }, cameras: {}, createdAt: 'x', updatedAt: 'x' });
    const app = await buildServer(base, db, services(twoCameras()));
    expect((await app.inject('/api/v1/replay-sets/rs-old')).json().selector).toEqual({ kind: 'tags', tags: [`production=${PRODUCTION}`] });
    expect((await app.inject('/api/v1/replay-sets')).json()[0].selector).toEqual({ kind: 'tags', tags: [`production=${PRODUCTION}`] });
    // It resolves the same cameras the production selector did.
    expect((await app.inject({ method: 'POST', url: '/api/v1/replay-sets/rs-old/resolve' })).json()).toMatchObject({ ok: true, cameras: [{ key: 'video_in_0' }, { key: 'video_in_1' }] });
    expect((await create(app, { kind: 'production', productionId: PRODUCTION })).statusCode).toBe(400);
    expect((await app.inject('/api/v1/productions')).statusCode).toBe(404);
  });
});

describe('a replay set keeps its output and can change its sources', () => {
  const OUT = 'srt://receiver.example.net:5031';
  const patch = (app: Awaited<ReturnType<typeof buildServer>>, id: string, payload: object) => app.inject({ method: 'PATCH', url: `/api/v1/replay-sets/${id}`, payload });
  const make = (app: Awaited<ReturnType<typeof buildServer>>, extra: object = {}) =>
    app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup final', selector: { kind: 'tags', tags: [`production=${PRODUCTION}`] }, ...extra } });

  it('returns outputUri from POST and GET, and leaves it out when there is none', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    const res = await make(app, { outputUri: OUT });
    expect(res.statusCode).toBe(201);
    const set = res.json();
    expect(set.outputUri).toBe(OUT);
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).json().outputUri).toBe(OUT);
    expect((await app.inject('/api/v1/replay-sets')).json()[0].outputUri).toBe(OUT);
    const plain = (await make(app)).json();
    expect(plain).not.toHaveProperty('outputUri');
    expect((await app.inject(`/api/v1/replay-sets/${plain.id}`)).json()).not.toHaveProperty('outputUri');
  });

  it('answers 400 to an outputUri that is not an SRT address or is over 500 characters', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    expect((await make(app, { outputUri: 'http://x' })).statusCode).toBe(400);
    expect((await make(app, { outputUri: `srt://h/${'a'.repeat(500)}` })).statusCode).toBe(400);
    const set = (await make(app, { outputUri: OUT })).json();
    expect((await patch(app, set.id, { outputUri: 'http://x' })).statusCode).toBe(400);
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).json().outputUri).toBe(OUT);
  });

  it('sets, changes and removes the output with PATCH; null removes it and the GET leaves the field out', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    const set = (await make(app)).json();
    expect((await patch(app, set.id, { outputUri: OUT })).json().outputUri).toBe(OUT);
    expect((await patch(app, set.id, { name: 'Renamed' })).json().outputUri).toBe(OUT);
    const removed = await patch(app, set.id, { outputUri: null });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).not.toHaveProperty('outputUri');
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).json()).not.toHaveProperty('outputUri');
  });

  it('changes the selector with PATCH, keeps the camera edits, and resolve then finds the new selector\'s cameras', async () => {
    const s = store({
      [`/flows?tag.production=${PRODUCTION}`]: [multi('f-b', 1, 'Cam B'), multi('f-a', 0, 'Cam A')],
      '/flows?tag.other=1': [multi('f-c', 0, 'Cam C')],
      '/flows/f-a': multi('f-a', 0, 'Cam A'), '/flows/f-b': multi('f-b', 1, 'Cam B'), '/flows/f-c': multi('f-c', 0, 'Cam C'),
      '/flows/f-a-v': member('f-a', 1280, 720), '/flows/f-b-v': member('f-b', 1280, 720), '/flows/f-c-v': member('f-c', 1280, 720),
      '/flows/f-a/segments?limit=1&reverse_order=true': seg(2000), '/flows/f-b/segments?limit=1&reverse_order=true': seg(2000), '/flows/f-c/segments?limit=1&reverse_order=true': seg(2000),
    });
    const app = await buildServer(base, fakeDb(), services(s));
    const set = (await make(app, { cameras: { video_in_0: { label: 'Wide' } } })).json();
    expect((await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/resolve` })).json().cameras).toHaveLength(2);
    const res = await patch(app, set.id, { selector: { kind: 'tags', tags: ['other=1'] } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ selector: { kind: 'tags', tags: ['other=1'] }, cameras: { video_in_0: { label: 'Wide' } }, gateway: 'tams.test' });
    const resolved = (await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/resolve` })).json();
    expect(resolved.cameras.map((c: { flowId: string; label: string }) => [c.flowId, c.label])).toEqual([['f-c', 'Wide']]);
    const eps = await patch(app, set.id, { selector: { kind: 'endpoints', flowIds: ['f-a'] } });
    expect(eps.json().selector).toEqual({ kind: 'endpoints', flowIds: ['f-a'] });
  });

  it('answers 400 to an invalid selector and changes nothing', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    const set = (await make(app, { outputUri: OUT })).json();
    expect((await patch(app, set.id, { selector: { kind: 'tags', tags: [] } })).statusCode).toBe(400);
    expect((await patch(app, set.id, { selector: { kind: 'endpoints', flowIds: Array.from({ length: 15 }, (_, i) => `f${i}`) } })).statusCode).toBe(400);
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).json()).toEqual(set);
  });

  it('starts without an output when no srtUri is sent (an empty body), even when the set has an outputUri', async () => {
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, oscAccessToken: 'tok', startTiming: { timeoutMs: 300, pollMs: 2 } }));
    const set = (await make(app, { outputUri: OUT })).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} });
    expect(res.statusCode).toBe(200);
    const built = calls.find((c) => c.path === '/api/flows' && c.method === 'POST')!.json as { blocks: { id: string }[] };
    expect(built.blocks.map((b) => b.id)).not.toContain('srt_air');
    expect(JSON.stringify(calls)).not.toContain('receiver.example.net');
  });

  it('goes live the margin the Studio sends, else the backend default, and refuses one out of range', async () => {
    const marginOf = () => (vi.mocked(goLiveWhenReady).mock.calls.at(-1)![3] as { marginMs?: number }).marginMs;
    const { strom } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, oscAccessToken: 'tok', startTiming: { timeoutMs: 300, pollMs: 2 }, liveMarginMs: 2000 }));
    const set = (await make(app, {})).json();
    const start = (payload: object) => app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload });
    expect((await start({ liveMarginMs: 1200 })).statusCode).toBe(200);
    expect(marginOf()).toBe(1200);
    expect((await start({})).statusCode).toBe(200);
    expect(marginOf()).toBe(2000);
    expect((await start({ liveMarginMs: 20_000 })).statusCode).toBe(400);
    expect((await start({ liveMarginMs: -1 })).statusCode).toBe(400);
  });

  it('tells the Studio the backend default margin, null when Strom chooses', async () => {
    const withMargin = await buildServer(base, fakeDb(), { liveMarginMs: 2000 });
    expect((await withMargin.inject('/api/v1/config')).json()).toEqual({ liveMarginMs: 2000 });
    const auto = await buildServer(base, fakeDb(), {});
    expect((await auto.inject('/api/v1/config')).json()).toEqual({ liveMarginMs: null });
  });

  it('lists, resolves and starts a set stored before outputUri existed, as before', async () => {
    const db = fakeDb();
    await (db.docs as unknown as { insert: (d: object) => Promise<unknown> }).insert({ _id: 'rs-old', type: 'replay-set', name: 'Old', gateway: 'tams.test', selector: { kind: 'tags', tags: [`production=${PRODUCTION}`] }, cameras: {}, createdAt: 'x', updatedAt: 'x' });
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, db, services(twoCameras(), { strom, oscAccessToken: 'tok', startTiming: { timeoutMs: 300, pollMs: 2 } }));
    const listed = (await app.inject('/api/v1/replay-sets')).json();
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty('outputUri');
    expect((await app.inject({ method: 'POST', url: '/api/v1/replay-sets/rs-old/resolve' })).json()).toMatchObject({ ok: true });
    const res = await app.inject({ method: 'PUT', url: '/api/v1/replay-sets/rs-old/playback', payload: { srtUri: SRT } });
    expect(res.statusCode).toBe(200);
    expect(calls.some((c) => c.path === '/api/flows' && c.method === 'POST')).toBe(true);
  });
});

describe('a replay that is not kept', () => {
  it('is saved by default, can be made without being kept, and can be kept later', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    const kept = (await create(app)).json();
    expect(kept.saved).toBe(true);
    const temp = (await app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Run now', selector: { kind: 'tags', tags: [`production=${PRODUCTION}`] }, saved: false } })).json();
    expect(temp.saved).toBe(false);
    expect((await app.inject(`/api/v1/replay-sets/${temp.id}`)).json().saved).toBe(false);
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/replay-sets/${temp.id}`, payload: { saved: true } });
    expect(patched.json().saved).toBe(true);
  });
});

describe('starting a replay from a set', () => {
  const ready = { oscAccessToken: 'tok', startTiming: { timeoutMs: 300, pollMs: 2 } };

  it('answers 503 without Strom', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    const set = (await create(app)).json();
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } })).statusCode).toBe(503);
  });

  it('refuses the whole start, builds nothing, and reports each camera when one fails the check', async () => {
    const s = twoCameras();
    const orig = s.get;
    s.get = (async (p: string) => (p === '/flows/f-b/segments?limit=1&reverse_order=true' ? [] : orig(p))) as typeof s.get;
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(s, { strom, ...ready }));
    const set = (await create(app)).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    expect(res.statusCode).toBe(409);
    expect(res.json().report).toMatchObject({ ok: false, cameras: [{ key: 'video_in_0', ok: true }, { key: 'video_in_1', ok: false, reason: 'no_footage' }] });
    expect(calls).toEqual([]);
  });

  it('starts the replay on the resolved cameras, in order, and the status names their keys', async () => {
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ flowId: 'flow-1', cameras: [{ key: 'video_in_0', label: 'Cam A', flowId: 'f-a' }, { key: 'video_in_1', label: 'Cam B', flowId: 'f-b' }] });

    const built = calls.find((c) => c.path === '/api/flows' && c.method === 'POST')!.json as { blocks: { id: string; properties: Record<string, unknown> }[] };
    expect(built.blocks.find((b) => b.id === 'cama1')!.properties['source']).toBe('tams+https://tams.test/flows/f-a');
    expect(built.blocks.find((b) => b.id === 'cama2')!.properties['source']).toBe('tams+https://tams.test/flows/f-b');
    expect(built.blocks.find((b) => b.id === 'cama1')!.properties['group']).toBe(`studio-${set.id}`);
    expect(calls.some((c) => c.path === '/api/osc/pat/flow-1' && c.method === 'PUT')).toBe(true);

    const status = (await app.inject(`/api/v1/groups/${set.id}/playback`)).json();
    expect(status.cameras).toEqual([{ index: 0, label: 'Cam A', flowId: 'f-a', key: 'video_in_0' }, { index: 1, label: 'Cam B', flowId: 'f-b', key: 'video_in_1' }]);
  });

  it('starts without an output when none is given: the flow has no SRT output, and the status says so', async () => {
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} });
    expect(res.statusCode).toBe(200);
    const built = calls.find((c) => c.path === '/api/flows' && c.method === 'POST')!.json as { blocks: { id: string }[] };
    expect(built.blocks.map((b) => b.id)).not.toContain('srt_air');
    expect(built.blocks.map((b) => b.id)).toContain('whep_pgm');
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: 'not an address' } })).statusCode).toBe(400);
  });

  it('reads the cameras from the connection of the set, and builds the flow on that host, not on the Default', async () => {
    const OTHER = 'https://olivedev-store.eyevinn-tams-gateway.auto.prod-se.osaas.io';
    const answers = twoCameras();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('token.svc')) return new Response(JSON.stringify({ token: 't', expiry: Math.floor(Date.now() / 1000) + 600 }), { status: 200 });
      try {
        return new Response(JSON.stringify(await answers.get(String(url).slice(OTHER.length))), { status: 200 });
      } catch {
        return new Response('{}', { status: 404 });
      }
    }) as unknown as typeof fetch;
    try {
      const { strom, calls } = fakeStrom();
      // The Default store holds nothing: a replay that reads it would find no cameras.
      const app = await buildServer(base, fakeDb(), services(store({ [`/flows?tag.production=${PRODUCTION}`]: [] }), { strom, ...ready }));
      const conn = (await app.inject({ method: 'POST', url: '/api/v1/tams-connections', payload: { name: 'Dev store', gatewayUrl: OTHER } })).json();
      const made = (await app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup', selector: { kind: 'tags', tags: [`production=${PRODUCTION}`] }, connectionId: conn.id } })).json();
      const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${made.id}/playback`, payload: {} });
      expect(res.statusCode).toBe(200);
      const built = calls.find((c) => c.path === '/api/flows' && c.method === 'POST')!.json as { blocks: { id: string; properties: Record<string, unknown> }[] };
      expect(built.blocks.find((b) => b.id === 'cama1')!.properties['source']).toBe(`tams+https://${new URL(OTHER).host}/flows/f-a`);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('starts ONE flow with two groups, waits until it plays, sets the buses, and answers the status of either screen from it', async () => {
    const { strom, calls, buses } = fakeStrom({ pausedLists: 3 });
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    expect(res.statusCode).toBe(200);
    const posts = calls.filter((c) => c.path === '/api/flows' && c.method === 'POST');
    expect(posts).toHaveLength(1);
    const built = posts[0]!.json as { name: string; blocks: { id: string; properties: Record<string, unknown> }[] };
    expect(built.name).toBe('Open Replay: Cup final');
    expect(built.blocks.find((b) => b.id === 'camb1')!.properties['group']).toBe(`studio-${set.id}-prv`);
    expect(built.blocks.find((b) => b.id === 'camb2')!.properties['source']).toBe('tams+https://tams.test/flows/f-b');
    expect(built.blocks.map((b) => b.id)).toEqual(expect.arrayContaining(['srt_air', 'busP', 'busV', 'whep_prv']));
    expect(calls.filter((c) => /\/api\/flows\/[^/]+\/start$/.test(c.path)).map((c) => c.path)).toEqual(['/api/flows/flow-1/start']);
    expect(buses).toEqual({ busP: 0, busV: 1 });
    // Both screens are asked about by their ids and answered from the one flow, with the same camera keys.
    const status = (await app.inject(`/api/v1/groups/${set.id}-prv/playback`)).json();
    expect(status).toMatchObject({ running: true, flowId: 'flow-1', srtUri: SRT, outdated: false, side: 'b', onAir: 'a' });
    expect(status.cameras.map((c: { key: string | null }) => c.key)).toEqual(['video_in_0', 'video_in_1']);
  });

  it('does not set the buses before the flow plays, and sets them again when the first call does not stick', async () => {
    // The set was left with group b on air; the flow starts with that, and the first two bus calls are ignored by Strom.
    const { strom, calls, buses } = fakeStrom({ pausedLists: 2, ignoreBusPatches: 2, forgetsBuild: true });
    const db = fakeDb();
    const app = await buildServer(base, db, services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    await db.docs.insert({ ...(await db.docs.get(set.id)), onAir: 'b' } as never);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} })).statusCode).toBe(200);
    const firstCut = calls.findIndex((c) => /\/blocks\/bus[PV]\/properties$/.test(c.path) && c.method === 'PATCH');
    const lists = calls.map((c, i) => ({ c, i })).filter((x) => x.c.path === '/api/flows' && x.c.method === 'GET');
    expect(lists.length).toBeGreaterThanOrEqual(3);
    expect(lists.filter((x) => x.i < firstCut).length).toBeGreaterThanOrEqual(3);
    expect(buses).toEqual({ busP: 1, busV: 0 });
  });

  it('takes the single flow down when it does not play, or the buses do not take, and answers an error', async () => {
    const never = fakeStrom({ neverPlaying: true });
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: never.strom, ...ready }));
    const set = (await create(app)).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/did not reach playing/);
    expect(never.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/flows/flow-1']);

    const db = fakeDb();
    const stuck = fakeStrom({ ignoreBusPatches: 1000, forgetsBuild: true });
    const app2 = await buildServer(base, db, services(twoCameras(), { strom: stuck.strom, ...ready }));
    const set2 = (await create(app2)).json();
    await db.docs.insert({ ...(await db.docs.get(set2.id)), onAir: 'b' } as never);
    const res2 = await app2.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set2.id}/playback`, payload: {} });
    expect(res2.statusCode).toBe(502);
    expect(res2.json().error).toMatch(/would not set the program and preview buses/);
    expect(stuck.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/flows/flow-1']);
  });

  it('removes the one flow when the start is refused, and never builds a second', async () => {
    const { strom, calls } = fakeStrom();
    const real = strom.request.bind(strom);
    (strom as unknown as { request: typeof strom.request }).request = async (path, init) => (path === '/api/flows/flow-1/start' ? { ok: false, status: 500, body: {} } : real(path, init));
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } })).statusCode).toBeGreaterThanOrEqual(500);
    expect(calls.filter((c) => c.path === '/api/flows' && c.method === 'POST')).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/flows/flow-1']);
  });

  it('replaces the running flow, and the two flows of a replay from before ADR-0016, when it is started again', async () => {
    const { strom, calls, created } = fakeStrom();
    const cam = (id: string, group: string) => ({ id, block_definition_id: 'builtin.media_player', properties: { group } });
    created.push({ id: 'old-pgm', blocks: [cam('cam1', 'studio-RS')] }, { id: 'old-prv', blocks: [cam('cam1', 'studio-RS-prv')] });
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    for (const c of created) c.blocks = [cam('cam1', c.id === 'old-pgm' ? `studio-${set.id}` : `studio-${set.id}-prv`)];
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} })).statusCode).toBe(200);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path).sort()).toEqual(['/api/flows/old-pgm', '/api/flows/old-prv']);
  });

  it('stops the replay\'s flow when it is stopped, from either id', async () => {
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/groups/${set.id}-prv/playback` })).statusCode).toBe(200);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/flows/flow-1']);
  });

  it('gives no camera keys once the running flow is not the one the set started', async () => {
    const { strom } = fakeStrom();
    const db = fakeDb();
    const app = await buildServer(base, db, services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    const doc = await db.docs.get(set.id);
    await db.docs.insert({ ...doc, running: { ...(doc as unknown as { running: object }).running, flowId: 'an-older-flow' } } as never);
    const status = (await app.inject(`/api/v1/groups/${set.id}/playback`)).json();
    expect(status.cameras.map((c: { key: string | null }) => c.key)).toEqual([null, null]);
  });

  it('refuses a bad SRT address and an unknown set', async () => {
    const { strom } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: 'http://h' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/replay-sets/rs-nope/playback', payload: { srtUri: SRT } })).statusCode).toBe(404);
  });
});

describe('Take (ADR-0016)', () => {
  const ready = { oscAccessToken: 'tok', startTiming: { timeoutMs: 300, pollMs: 2 } };
  async function running(opts: FakeOptions = {}) {
    const fake = fakeStrom(opts);
    const db = fakeDb();
    const app = await buildServer(base, db, services(twoCameras(), { strom: fake.strom, ...ready }));
    const set = (await create(app)).json();
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } })).statusCode).toBe(200);
    const take = () => app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/take` });
    const cuts = () => fake.calls.filter((c) => /\/blocks\/bus[PV]\/properties$/.test(c.path) && c.method === 'PATCH').map((c) => `${/bus[PV]/.exec(c.path)![0]}=${(c.json as { properties: { program: number } }).properties.program}`);
    return { ...fake, app, db, set, take, cuts };
  }

  it('sets busP to the other group and busV to the one that was on air, two calls at once, and flips and keeps onAir', async () => {
    const t = await running();
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('a');
    const before = t.cuts().length;
    const res = await t.take();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } });
    expect(t.cuts().slice(before).sort()).toEqual(['busP=1', 'busV=0']);
    expect(t.state.maxInFlight).toBe(2); // not one after the other
    expect(t.buses).toEqual({ busP: 1, busV: 0 });
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('b');
    // And back again.
    expect((await t.take()).json()).toEqual({ onAir: 'a', roles: { pgm: 'a', prv: 'b' } });
    expect(t.buses).toEqual({ busP: 0, busV: 1 });
  });

  it('re-cues nothing: no command goes to either group, only the two buses are touched', async () => {
    const t = await running();
    const from = t.calls.length;
    await t.take();
    const sent = t.calls.slice(from).filter((c) => c.method !== 'GET').map((c) => c.path.replace(/^\/api\/flows\/[^/]+/, ''));
    expect(sent.sort()).toEqual(['/blocks/busP/properties', '/blocks/busV/properties']);
  });

  it('maps the screens to the other groups once it is done', async () => {
    const t = await running();
    await t.take();
    const pgm = (await t.app.inject(`/api/v1/groups/${t.set.id}/playback`)).json();
    const prv = (await t.app.inject(`/api/v1/groups/${t.set.id}-prv/playback`)).json();
    expect(pgm).toMatchObject({ onAir: 'b', side: 'b', group: `studio-${t.set.id}-prv` });
    expect(prv).toMatchObject({ onAir: 'b', side: 'a', group: `studio-${t.set.id}` });
    expect(pgm.programPath).not.toBe(prv.programPath);
  });

  it('runs Takes of one replay one after the other, so three Takes end on b', async () => {
    const t = await running();
    const all = await Promise.all([t.take(), t.take(), t.take()]);
    expect(all.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(all.map((r) => r.json().onAir)).toEqual(['b', 'a', 'b']);
    expect(t.state.maxInFlight).toBe(2); // two calls of one Take, never the calls of two Takes
    expect(t.buses).toEqual({ busP: 1, busV: 0 });
  });

  it('answers 409 when the replay is not running, from before ADR-0016, or its flow is not playing, and 404 for an unknown set', async () => {
    const idle = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: idle.strom, ...ready }));
    const set = (await create(app)).json();
    const none = await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/take` });
    expect(none.statusCode).toBe(409);
    expect(none.json().error).toMatch(/not running/);
    expect((await app.inject({ method: 'POST', url: '/api/v1/replay-sets/rs-nope/take' })).statusCode).toBe(404);
    // A flow of the old layout: camera players but no buses.
    idle.created.push({ id: 'old', blocks: [{ id: 'cam1', block_definition_id: 'builtin.media_player', properties: { group: `studio-${set.id}` } }] });
    const old = await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/take` });
    expect(old.statusCode).toBe(409);
    expect(old.json().error).toMatch(/start it again/);
    expect(idle.calls.some((c) => c.method === 'PATCH')).toBe(false);

    const t = await running();
    t.created[0] = { ...t.created[0]!, blocks: t.created[0]!.blocks };
    const real = t.strom.request.bind(t.strom);
    (t.strom as unknown as { request: typeof t.strom.request }).request = async (path, init) => {
      const out = await real(path, init);
      if (path === '/api/flows' && !init?.method) for (const f of (out.body['flows'] as { gst_state: string }[])) f.gst_state = 'Paused';
      return out;
    };
    const from = t.cuts().length;
    const paused = await t.take();
    expect(paused.statusCode).toBe(409);
    expect(paused.json().error).toMatch(/not playing/);
    expect(t.cuts().length).toBe(from);
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('a');
  });

  it('retries a refused bus once, and when it is refused again puts the other back and keeps onAir', async () => {
    const t = await running();
    t.state.failBus = { bus: 'busV', times: 1 };
    expect((await t.take()).statusCode).toBe(200);
    expect(t.buses).toEqual({ busP: 1, busV: 0 });
    t.state.failBus = { bus: 'busV', times: 5 };
    const res = await t.take();
    expect(res.statusCode).toBe(502);
    expect(t.buses.busP).toBe(1); // put back to what it was before this Take
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('b');
  });

  it('puts the buses back when the new roles cannot be kept', async () => {
    const t = await running();
    const docs = t.db.docs as unknown as { insert: (d: unknown) => Promise<unknown> };
    const real = docs.insert.bind(docs);
    let fail = false;
    docs.insert = async (d) => { if (fail) throw new Error('couch is down'); return real(d); };
    fail = true;
    const res = await t.take();
    expect(res.statusCode).toBe(502);
    expect(t.buses).toEqual({ busP: 0, busV: 1 });
  });

  it('answers 503 without a Strom', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    expect((await app.inject({ method: 'POST', url: '/api/v1/replay-sets/rs-1/take' })).statusCode).toBe(503);
  });
});
