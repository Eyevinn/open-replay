import { limits } from '../lib/switcher.js';
import { describe, expect, it, vi } from 'vitest';
import { runnersOf } from '../lib/runner-registry.js';
import { goLiveWhenReady } from '../lib/replay-live.js';
import type { Db } from '../db/index.js';
import { checkCameras, checkSet, resolveCameras, STALE_AFTER_MS, type StoreReader } from '../lib/replay-set.js';
import { StromClient } from '../lib/strom.js';
import type { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { MockStrom, switcherDefinition } from './mock-strom.js';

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
    expect((await resolveCameras(store({ [`/flows?tag.production=${PRODUCTION}`]: [] }), productionSet)).problems).toEqual(['No source in the store carries this tag.']);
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

  it('words the refusals the Studio shows with "source", never "stream"', async () => {
    const s = twoCameras();
    const orig = s.get;
    s.get = (async (p: string) => (p === '/flows/f-b' ? { ...multi('f-b', 1, 'Cam B'), flow_collection: [{ id: 'f-b-a', role: 'audio-0' }] } : orig(p))) as typeof s.get;
    const noVideo = (await run(s)).cameras[1]!;
    expect(noVideo).toMatchObject({ reason: 'no_video', message: 'The source holds no video.' });
    const gone = store({ '/flows/gone': new Error('the store answered 404 for /flows/gone') });
    const [missing] = (await checkCameras(gone, await resolveCameras(gone, { selector: { kind: 'endpoints', flowIds: ['gone'] }, cameras: {} }), NOW)).cameras;
    expect(missing).toMatchObject({ reason: 'not_found', message: 'The store has no such source.' });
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
    const report = await checkCameras(store({}), { cameras: [], problems: ['No source in the store carries this tag.'] }, NOW);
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
  /** The first n calls that set `sw` properties answer 200 and change nothing, as Strom did right after a start (spike, 2026-12-10). */
  ignoreSwPatches?: number;
  /** Report the flow as `Paused` for this many flow lists, then `Playing`. */
  pausedLists?: number;
  /** Never reaches Playing. */
  neverPlaying?: boolean;
  /** The switcher starts on program 0, preview 1, strip set 0 whatever it was built with, as if a property set before the flow plays were lost. */
  forgetsBuild?: boolean;
  /** The properties its `builtin.strip_switcher` lists; the current ones when absent. */
  switcherProperties?: string[];
  /** What reading the definition answers instead: a status, or `throw` for a Strom that cannot be reached. */
  definition?: { status: number } | 'throw';
}

/** A Strom that records what it is asked, answers a flow list from what was created, keeps the one switcher's values, and reports a moving group so the live call ends at once. */
function fakeStrom(opts: FakeOptions = {}) {
  const calls: { path: string; method: string; json?: unknown }[] = [];
  const created: { id: string; blocks: unknown[] }[] = [];
  /** The switcher `sw`: with 2 cameras per group the inputs are a0 a1 b0 b1 clipa clipb = 0..5. */
  const sw = { program: 0, preview: 1, strip_set: 0 };
  /** The bodies of the PATCHes of `sw`, one per call. */
  const patches: Record<string, number>[] = [];
  const state = { ignore: opts.ignoreSwPatches ?? 0, paused: opts.pausedLists ?? 0, inFlight: 0, maxInFlight: 0, failSw: null as null | { times: number } };
  const strom = {
    url: 'http://strom.test',
    authHeaders: {},
    request: async (path: string, init?: { method?: string; json?: unknown }) => {
      const method = init?.method ?? 'GET';
      calls.push({ path, method, json: init?.json });
      if (path === '/api/blocks/builtin.strip_switcher') {
        if (opts.definition === 'throw') throw new Error('connect ECONNREFUSED');
        if (opts.definition) return { ok: false, status: opts.definition.status, body: { error: 'x' } };
        return { ok: true, status: 200, body: switcherDefinition(opts.switcherProperties) };
      }
      if (path === '/api/flows' && method === 'POST') {
        const id = `flow-${calls.filter((c) => c.path === '/api/flows' && c.method === 'POST').length}`;
        const flow = init!.json as { blocks: { id: string; properties: Record<string, unknown> }[] };
        created.push({ id, blocks: flow.blocks });
        // A flow starts with the values it was built with.
        const built = flow.blocks.find((b) => b.id === 'sw')?.properties;
        Object.assign(sw, opts.forgetsBuild || !built ? { program: 0, preview: 1, strip_set: 0 } : { program: built['program'], preview: built['preview'], strip_set: built['strip_set'] });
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
      if (/\/blocks\/sw\/properties$/.test(path)) {
        if (method === 'PATCH') {
          state.inFlight++;
          state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
          await new Promise((r) => setTimeout(r, 5));
          state.inFlight--;
          if (state.failSw && state.failSw.times > 0) {
            state.failSw.times--;
            return { ok: false, status: 500, body: { error: 'refused' } };
          }
          if (state.ignore > 0) state.ignore--;
          else {
            const set = (init!.json as { properties: Record<string, number> }).properties;
            patches.push(set);
            for (const k of ['program', 'preview', 'strip_set'] as const) if (typeof set[k] === 'number') sw[k] = set[k]!;
          }
        }
        return { ok: true, status: 200, body: { block_id: 'sw', properties: { ...sw }, rejected: {} } };
      }
      if (path.endsWith('/strip-layout')) return { ok: true, status: 200, body: { width: 960, height: 270, columns: 2, rows: 1, tiles: [0, 1].map((i) => ({ input: i, x: i * 480, y: 0, width: 480, height: 270 })) } };
      return { ok: true, status: 200, body: { program_input: 0, preview_input: 1, properties: { program: 0 }, range: { start: { t: '1' }, live_edge: { t: '9' } }, motion: { speed: 1, live: true, cursor: { at: { t: '5' } } } } };
    },
  } as unknown as StromClient;
  return { strom, calls, sw, patches, state, created };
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

  it('answers clipEndAction: freeze until it is set, then what was set (#278)', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    const set = (await create(app)).json();
    expect(set.clipEndAction).toBe('freeze');
    await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/clip-end-action`, payload: { endAction: 'loop' } });
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).json().clipEndAction).toBe('loop');
    expect((await app.inject('/api/v1/replay-sets')).json()[0].clipEndAction).toBe('loop');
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
    // Only the cleanup of the export folder at start (ADR-0023) touches Strom: nothing is built.
    expect(calls.filter((c) => !c.path.startsWith('/api/media'))).toEqual([]);
  });

  describe('a Strom that refuses to start the new flow', () => {
    const PORT_IN_USE = 'Pipeline state change failed: Failed to start: Element failed to change its state; srt_air:srtsink: Could not open resource for writing. (Failed to open SRT: failed to bind socket (reason: Operation not supported: Another socket is already listening on the same port))';

    const startAgainst = async (failStart: ConstructorParameters<typeof MockStrom>[0] extends infer O ? (O extends { failStart?: infer F } ? F : never) : never) => {
      const mock = new MockStrom({ failStart });
      try {
        const strom = new StromClient({ url: await mock.listen(), key: undefined });
        const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
        const set = (await create(app)).json();
        const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
        return { res, requests: [...mock.requests] };
      } finally {
        await mock.close();
      }
    };

    it('passes Strom\'s error and details on, and removes the flow it created', async () => {
      const { res, requests } = await startAgainst({ error: 'Pipeline error', details: 'no NVENC session left' });
      expect(res.statusCode).toBe(502);
      expect(res.json().error).toBe('Strom would not start the replay (500): Pipeline error: no NVENC session left');
      expect(requests.indexOf('POST /api/flows/flow-1/start')).toBeGreaterThan(-1);
      expect(requests).toContain('DELETE /api/flows/flow-1');
    });

    it('passes on the whole reason of an SRT port already in use (#337)', async () => {
      const { res } = await startAgainst({ error: 'Failed to start flow', details: PORT_IN_USE });
      expect(res.statusCode).toBe(502);
      expect(res.json().error).toBe(`Strom would not start the replay (500): Failed to start flow: ${PORT_IN_USE}`);
      expect(res.json().error).toContain('Another socket is already listening on the same port');
    });

    it('leaves the passphrase and stream ID of an SRT address out', async () => {
      const address = 'srt://127.0.0.1:45871?mode=listener&passphrase=fake-pass\'123&StreamID=#!::r=fake-cam,m=publish&latency=200';
      const { res } = await startAgainst({ error: `Cannot open '${address}'`, details: `uri="${address}"` });
      const { error } = res.json();
      expect(error).not.toMatch(/fake-pass|123|fake-cam|publish/);
      expect(error).toContain('uri="srt://127.0.0.1:45871?mode=listener&passphrase=***&StreamID=***&latency=200"');
    });

    it('cuts a reason that is still too long, and marks the cut', async () => {
      const { res } = await startAgainst({ error: 'x'.repeat(5000), details: 'y'.repeat(5000) });
      expect(res.json().error).toBe(`Strom would not start the replay (500): ${'x'.repeat(1000)}…`);
    });

    it('redacts before it cuts, so a cut leaves no part of a secret', async () => {
      const { res } = await startAgainst({ details: `${'x'.repeat(980)}?passphrase=${'fake'.repeat(20)}` });
      expect(res.json().error).not.toContain('fake');
    });

    it('answers with the status code alone when the body has neither field or is not JSON', async () => {
      for (const body of [{}, 'upstream gone']) {
        const { res, requests } = await startAgainst(body);
        expect(res.json().error).toBe('Strom would not start the replay (500).');
        expect(requests).toContain('DELETE /api/flows/flow-1');
      }
    });
  });

  it('leaves the passphrase out when Strom answers the create without a flow id and echoes the address (#337)', async () => {
    const { strom } = fakeStrom();
    const orig = strom.request.bind(strom);
    strom.request = (async (path, init) =>
      path === '/api/flows' && init?.method === 'POST' ? { ok: false, status: 400, body: { error: 'Invalid flow', srt_uri: 'srt://127.0.0.1:5031?passphrase=fake-pass-123&streamid=fake-cam' } } : orig(path, init)) as typeof strom.request;
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain('Strom would not create the replay');
    expect(res.json().error).toContain('passphrase=***&streamid=***');
    expect(res.json().error).not.toMatch(/fake-pass-123|fake-cam/);
  });

  describe('a Strom that may be too old for the two-bus switcher', () => {
    const OLD = ['num_inputs', 'strip_inputs', 'columns', 'program'];
    const startOn = async (opts: Parameters<typeof fakeStrom>[0]) => {
      const f = fakeStrom(opts);
      const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: f.strom, ...ready }));
      const set = (await create(app)).json();
      const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
      return { ...f, res };
    };

    it('answers 409 with a message naming what is missing, and creates and removes no flow', async () => {
      const { res, calls } = await startOn({ switcherProperties: OLD });
      expect(res.statusCode).toBe(409);
      expect(res.json().report).toBeUndefined();
      expect(res.json().error).toMatch(/This Strom cannot run a replay yet.*no buses, strip_sets, audio properties.*Update Strom/);
      expect(calls.some((c) => c.path === '/api/flows' || c.method === 'DELETE')).toBe(false);
    });

    it('names only the property that is missing', async () => {
      const { res } = await startOn({ switcherProperties: ['buses', 'strip_sets', 'program'] });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatch(/no audio property/);
    });

    it('answers 409 when Strom does not know the block at all', async () => {
      const { res, calls } = await startOn({ definition: { status: 404 } });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatch(/no builtin\.strip_switcher block.*Update Strom/);
      expect(calls.some((c) => c.path === '/api/flows')).toBe(false);
    });

    it('answers 502, not a pass, when the definition cannot be read, and creates nothing', async () => {
      for (const definition of [{ status: 500 }, 'throw'] as const) {
        const { res, calls } = await startOn({ definition });
        expect(res.statusCode).toBe(502);
        expect(res.json().error).toMatch(/Could not check what this Strom can do.*Nothing was started/);
        expect(calls.some((c) => c.path === '/api/flows')).toBe(false);
      }
    });

    it('starts as before on a Strom with the current switcher', async () => {
      const { res, calls } = await startOn({});
      expect(res.statusCode).toBe(200);
      expect(calls.findIndex((c) => c.path === '/api/blocks/builtin.strip_switcher')).toBeLessThan(calls.findIndex((c) => c.path === '/api/flows' && c.method === 'POST'));
    });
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

  it('starts ONE flow with two groups, waits until it plays, sets the switcher in one call, and answers the status of either screen from it', async () => {
    const { strom, calls, sw, patches } = fakeStrom({ pausedLists: 3 });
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
    expect(built.blocks.map((b) => b.id)).toEqual(expect.arrayContaining(['srt_air', 'sw', 'whep_prv', 'whep_strip']));
    expect(built.blocks.map((b) => b.id)).not.toContain('busP');
    expect(calls.filter((c) => /\/api\/flows\/[^/]+\/start$/.test(c.path)).map((c) => c.path)).toEqual(['/api/flows/flow-1/start']);
    // Group a on air, 2 cameras per group: program on a's first camera, preview on b's first (input 2), the strip on a.
    expect(sw).toEqual({ program: 0, preview: 2, strip_set: 0 });
    expect(patches).toEqual([{ program: 0, preview: 2, strip_set: 0 }]);
    // Both screens are asked about by their ids and answered from the one flow, with the same camera keys.
    const status = (await app.inject(`/api/v1/groups/${set.id}-prv/playback`)).json();
    expect(status).toMatchObject({ running: true, flowId: 'flow-1', srtUri: SRT, outdated: false, side: 'b', onAir: 'a' });
    expect(status.cameras.map((c: { key: string | null }) => c.key)).toEqual(['video_in_0', 'video_in_1']);
  });

  it('does not set the switcher before the flow plays, and sets it again when the first call does not stick', async () => {
    // The set was left with group b on air; the flow starts with that, and the first two switcher calls are ignored by Strom.
    const { strom, calls, sw } = fakeStrom({ pausedLists: 2, ignoreSwPatches: 2, forgetsBuild: true });
    const db = fakeDb();
    const app = await buildServer(base, db, services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    await db.docs.insert({ ...(await db.docs.get(set.id)), onAir: 'b' } as never);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} })).statusCode).toBe(200);
    const firstCut = calls.findIndex((c) => /\/blocks\/sw\/properties$/.test(c.path) && c.method === 'PATCH');
    const lists = calls.map((c, i) => ({ c, i })).filter((x) => x.c.path === '/api/flows' && x.c.method === 'GET');
    expect(lists.length).toBeGreaterThanOrEqual(3);
    expect(lists.filter((x) => x.i < firstCut).length).toBeGreaterThanOrEqual(3);
    expect(sw).toEqual({ program: 2, preview: 0, strip_set: 1 });
  });

  it('takes the single flow down when it does not play, or the switcher does not take its values, and answers an error', async () => {
    const never = fakeStrom({ neverPlaying: true });
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: never.strom, ...ready }));
    const set = (await create(app)).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/did not reach playing/);
    expect(never.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/flows/flow-1']);

    const db = fakeDb();
    const stuck = fakeStrom({ ignoreSwPatches: 1000, forgetsBuild: true });
    const app2 = await buildServer(base, db, services(twoCameras(), { strom: stuck.strom, ...ready }));
    const set2 = (await create(app2)).json();
    await db.docs.insert({ ...(await db.docs.get(set2.id)), onAir: 'b' } as never);
    const res2 = await app2.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set2.id}/playback`, payload: {} });
    expect(res2.statusCode).toBe(502);
    expect(res2.json().error).toMatch(/would not set the program, preview and strip/);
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

  it('replaces the running flow, and the two flows of a replay from before ADR-0019, when it is started again', async () => {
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

  it('stops a running replay, with the second flow of an older one, and then deletes the set', async () => {
    const { strom, calls, created } = fakeStrom();
    const cam = (id: string, group: string) => ({ id, block_definition_id: 'builtin.media_player', properties: { group } });
    const db = fakeDb();
    const app = await buildServer(base, db, services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    created.push({ id: 'old-pgm', blocks: [cam('cam1', `studio-${set.id}`)] }, { id: 'old-prv', blocks: [cam('cam1', `studio-${set.id}-prv`)] });
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/replay-sets/${set.id}` })).statusCode).toBe(204);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path).sort()).toEqual(['/api/flows/old-pgm', '/api/flows/old-prv']);
    expect(created).toEqual([]);
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).statusCode).toBe(404);
  });

  it('stops the flow of a replay started from the set before it deletes the set', async () => {
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/replay-sets/${set.id}` })).statusCode).toBe(204);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/flows/flow-1']);
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).statusCode).toBe(404);
  });

  it('keeps the set and answers 502 when the replay cannot be stopped', async () => {
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    const real = strom.request.bind(strom);
    (strom as unknown as { request: typeof strom.request }).request = async (path, init) => {
      if (init?.method === 'DELETE') throw new Error('connect ECONNREFUSED');
      return real(path, init);
    };
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/replay-sets/${set.id}` });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/ECONNREFUSED/);
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).statusCode).toBe(200);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('deletes a set that is not running without touching Strom (with no Strom configured the first test above deletes it as before)', async () => {
    const { strom, calls } = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/replay-sets/${set.id}` })).statusCode).toBe(204);
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
    expect((await app.inject(`/api/v1/replay-sets/${set.id}`)).statusCode).toBe(404);
  });

  it('forgets the playlist runners of the replay when it is stopped or started again, so the status never says running for a dead flow', async () => {
    const { strom } = fakeStrom();
    const svc = services(twoCameras(), { strom, ...ready });
    const app = await buildServer(base, fakeDb(), svc);
    const set = (await create(app)).json();
    const stub = () => ({ runner: { stop: vi.fn(async () => undefined) } as never, playlistId: 'pl', skipped: [], clipIds: new Set<string>(), refresh: async () => undefined });
    const entries = runnersOf(svc).entries;
    await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} });
    entries.set(`${set.id}/a`, stub());
    entries.set(`${set.id}-prv/a`, stub());
    entries.set('other/a', stub());
    await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} });
    expect([...entries.keys()]).toEqual(['other/a']);
    entries.set(`${set.id}-prv/a`, stub());
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/groups/${set.id}/playback` })).statusCode).toBe(200);
    expect([...entries.keys()]).toEqual(['other/a']);
  });

  it('bounds the calls of a start, and says the old replay was removed when the new one could not be created', async () => {
    const { strom, calls, created } = fakeStrom();
    const real = strom.request.bind(strom);
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom, ...ready }));
    const set = (await create(app)).json();
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} })).statusCode).toBe(200);
    const timeouts: (number | undefined)[] = [];
    (strom as unknown as { request: typeof strom.request }).request = async (path, init) => {
      if (path !== '/api/flows' || init?.method === 'POST') timeouts.push(init?.timeoutMs);
      return path === '/api/flows' && init?.method === 'POST' ? { ok: false, status: 500, body: { error: 'no room' } } : real(path, init);
    };
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/would not create the replay.*previous replay had already been removed/);
    expect(timeouts.length).toBeGreaterThan(0);
    expect(timeouts.every((t) => t === limits.requestMs)).toBe(true);
    expect(created).toHaveLength(0);
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('says what Strom answered when the switcher never takes its values, and warns when the running cameras could not be stored', async () => {
    const refusing = fakeStrom({ forgetsBuild: true });
    refusing.state.failSw = { times: 1000 };
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: refusing.strom, ...ready }));
    const set = (await create(app)).json();
    const res = await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: {} });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/would not set the program.*last answer: Strom would not set the switcher \(500\)/);

    const db = fakeDb();
    const docs = db.docs as unknown as { insert: (d: Record<string, unknown>) => Promise<unknown> };
    const real = docs.insert.bind(docs);
    const { strom } = fakeStrom();
    const app2 = await buildServer(base, db, services(twoCameras(), { strom, ...ready }));
    const set2 = (await create(app2)).json();
    docs.insert = async (d) => { if (d['running']) throw Object.assign(new Error('conflict'), { statusCode: 409 }); return real(d); };
    const ok = await app2.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set2.id}/playback`, payload: {} });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().warning).toMatch(/could not be saved/);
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

describe('Take (ADR-0019, one switcher)', () => {
  const ready = { oscAccessToken: 'tok', startTiming: { timeoutMs: 300, pollMs: 2 } };
  async function running(opts: FakeOptions = {}) {
    const fake = fakeStrom(opts);
    const db = fakeDb();
    const app = await buildServer(base, db, services(twoCameras(), { strom: fake.strom, ...ready }));
    const set = (await create(app)).json();
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } })).statusCode).toBe(200);
    fake.patches.length = 0;
    const take = () => app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/take` });
    const strip = (screen: string) => app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/strip`, payload: { screen } });
    return { ...fake, app, db, set, take, strip };
  }

  it('swaps program and preview in ONE call on `sw` and flips and keeps onAir', async () => {
    const t = await running();
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('a');
    const res = await t.take();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } });
    // Program was a's camera 0 (input 0), preview b's camera 0 (input 2): swapped in one body.
    expect(t.patches).toEqual([{ program: 2, preview: 0 }]);
    expect(t.sw).toMatchObject({ program: 2, preview: 0 });
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('b');
    // And back again.
    expect((await t.take()).json()).toEqual({ onAir: 'a', roles: { pgm: 'a', prv: 'b' } });
    expect(t.sw).toMatchObject({ program: 0, preview: 2 });
  });

  it('derives onAir from the input on program: a clip player of b on program means b is on air', async () => {
    const t = await running();
    // PGM on a's clip player (input 4), PRV on b's camera 1 (input 3): a is on air. A Take puts b's camera 1 on program.
    t.sw.program = 4;
    t.sw.preview = 3;
    expect((await t.take()).json().onAir).toBe('b');
    expect(t.sw).toMatchObject({ program: 3, preview: 4 });
    // b's clip player (5) on program after the next Take, from a preview on it.
    t.sw.program = 3;
    t.sw.preview = 5;
    expect((await t.take()).json().onAir).toBe('b');
    t.sw.program = 1;
    t.sw.preview = 5;
    expect((await t.take()).json().onAir).toBe('b');
    t.sw.program = 5;
    t.sw.preview = 1;
    expect((await t.take()).json().onAir).toBe('a');
  });

  it('re-cues nothing: no command goes to either group, only one switcher call is made', async () => {
    const t = await running();
    const from = t.calls.length;
    await t.take();
    const sent = t.calls.slice(from).filter((c) => c.method !== 'GET').map((c) => c.path.replace(/^\/api\/flows\/[^/]+/, ''));
    expect(sent).toEqual(['/blocks/sw/properties']);
  });

  it('maps the screens to the other groups once it is done', async () => {
    const t = await running();
    await t.take();
    const pgm = (await t.app.inject(`/api/v1/groups/${t.set.id}/playback`)).json();
    const prv = (await t.app.inject(`/api/v1/groups/${t.set.id}-prv/playback`)).json();
    expect(pgm).toMatchObject({ onAir: 'b', side: 'b', group: `studio-${t.set.id}-prv`, mixer: { program: 0 } });
    expect(prv).toMatchObject({ onAir: 'b', side: 'a', group: `studio-${t.set.id}`, mixer: { program: 0 } });
    expect(pgm.programPath).not.toBe(prv.programPath);
  });

  it('runs Takes of one replay one after the other, so three Takes end on b', async () => {
    const t = await running();
    const all = await Promise.all([t.take(), t.take(), t.take()]);
    expect(all.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(all.map((r) => r.json().onAir)).toEqual(['b', 'a', 'b']);
    expect(t.state.maxInFlight).toBe(1);
    expect(t.sw).toMatchObject({ program: 2, preview: 0 });
  });

  it('answers 409 when the replay is not running, is of an older layout, or its flow is not playing, and 404 for an unknown set', async () => {
    const idle = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: idle.strom, ...ready }));
    const set = (await create(app)).json();
    const none = await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/take` });
    expect(none.statusCode).toBe(409);
    expect(none.json().error).toMatch(/not running/);
    expect((await app.inject({ method: 'POST', url: '/api/v1/replay-sets/rs-nope/take' })).statusCode).toBe(404);
    // Flows of the old layouts: camera players but no `sw`, and the first one-flow layout with ssa and busP.
    idle.created.push({ id: 'old', blocks: [{ id: 'cam1', block_definition_id: 'builtin.media_player', properties: { group: `studio-${set.id}` } }] });
    const old = await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/take` });
    expect(old.statusCode).toBe(409);
    expect(old.json().error).toMatch(/start it again/);
    idle.created[0]!.blocks = [{ id: 'cama1', block_definition_id: 'builtin.media_player', properties: { group: `studio-${set.id}` } }, ...['ssa', 'ssb', 'busP', 'busV'].map((id) => ({ id, block_definition_id: 'builtin.strip_switcher', properties: {} }))];
    expect((await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${set.id}/take` })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/strip`, payload: { screen: 'prv' } })).statusCode).toBe(409);
    expect(idle.calls.some((c) => c.method === 'PATCH')).toBe(false);

    const t = await running();
    const real = t.strom.request.bind(t.strom);
    (t.strom as unknown as { request: typeof t.strom.request }).request = async (path, init) => {
      const out = await real(path, init);
      if (path === '/api/flows' && !init?.method) for (const f of (out.body['flows'] as { gst_state: string }[])) f.gst_state = 'Paused';
      return out;
    };
    const paused = await t.take();
    expect(paused.statusCode).toBe(409);
    expect(paused.json().error).toMatch(/not playing/);
    expect(t.patches).toEqual([]);
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('a');
  });

  it('answers 502 when Strom refuses the swap, keeps onAir, and the next Take runs', async () => {
    const t = await running();
    t.state.failSw = { times: 1 };
    const res = await t.take();
    expect(res.statusCode).toBe(502);
    expect(t.patches).toEqual([]);
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('a');
    expect((await t.take()).statusCode).toBe(200);
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('b');
  });

  it('answers 502 when Strom answers other values than the swap, and does not flip onAir', async () => {
    const t = await running();
    t.state.ignore = 1; // the PATCH answers 200 with the old values
    const res = await t.take();
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/did not swap/);
    expect((await t.app.inject(`/api/v1/replay-sets/${t.set.id}`)).json().onAir).toBe('a');
  });

  it('answers 502 when Strom never answers the swap, does not wedge the queue, and the next Take runs', async () => {
    const t = await running();
    const was = { ...limits };
    limits.workMs = 120;
    try {
      const real = t.strom.request.bind(t.strom);
      let hang = 1;
      (t.strom as unknown as { request: typeof t.strom.request }).request = (path, init) => (init?.method === 'PATCH' && hang-- > 0 ? new Promise(() => undefined) : real(path, init));
      const started = Date.now();
      const hung = await t.take();
      expect(hung.statusCode).toBe(502);
      expect(hung.json().error).toMatch(/did not finish within/);
      expect(Date.now() - started).toBeLessThan(2000);
      // A Take queued behind the hung one is not stuck either.
      const next = await t.take();
      expect(next.statusCode).toBe(200);
      expect(next.json().onAir).toBe('b');
    } finally {
      Object.assign(limits, was);
    }
  });

  it('swaps back when the new roles cannot be kept', async () => {
    const t = await running();
    const docs = t.db.docs as unknown as { insert: (d: unknown) => Promise<unknown> };
    const real = docs.insert.bind(docs);
    let fail = false;
    docs.insert = async (d) => { if (fail) throw new Error('couch is down'); return real(d); };
    fail = true;
    const res = await t.take();
    expect(res.statusCode).toBe(502);
    expect(t.sw).toMatchObject({ program: 0, preview: 2 });
    expect(t.patches).toEqual([{ program: 2, preview: 0 }, { program: 0, preview: 2 }]);
  });

  it('answers 503 without a Strom', async () => {
    const app = await buildServer(base, fakeDb(), services(twoCameras()));
    expect((await app.inject({ method: 'POST', url: '/api/v1/replay-sets/rs-1/take' })).statusCode).toBe(503);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/replay-sets/rs-1/strip', payload: { screen: 'pgm' } })).statusCode).toBe(503);
  });

  describe('the strip', () => {
    it('moves strip_set to the group that holds the screen\'s role: PGM a -> 0, PRV -> 1, and after a Take the other way round', async () => {
      const t = await running();
      expect((await t.strip('prv')).json()).toEqual({ screen: 'prv', side: 'b', stripSet: 1 });
      expect(t.patches).toEqual([{ strip_set: 1 }]);
      expect((await t.strip('pgm')).json()).toEqual({ screen: 'pgm', side: 'a', stripSet: 0 });
      await t.take();
      expect((await t.strip('pgm')).json()).toEqual({ screen: 'pgm', side: 'b', stripSet: 1 });
      expect((await t.strip('prv')).json()).toEqual({ screen: 'prv', side: 'a', stripSet: 0 });
      expect(t.sw.strip_set).toBe(0);
    });
    it('touches nothing but strip_set, and rejects another screen', async () => {
      const t = await running();
      await t.strip('prv');
      expect(t.patches.every((p) => Object.keys(p).join() === 'strip_set')).toBe(true);
      expect((await t.strip('x')).statusCode).toBe(400);
    });
    it('answers 502 when Strom refuses, and 404 for an unknown set', async () => {
      const t = await running();
      t.state.failSw = { times: 1 };
      expect((await t.strip('prv')).statusCode).toBe(502);
      expect((await t.app.inject({ method: 'PUT', url: '/api/v1/replay-sets/rs-nope/strip', payload: { screen: 'pgm' } })).statusCode).toBe(404);
    });
  });
});

describe('Stop during a start', () => {
  // A start that would wait a minute for the flow to play: the tests finish in well under that only when Stop cancels it.
  const slow = { oscAccessToken: 'tok', startTiming: { timeoutMs: 60_000, pollMs: 5 } };
  const until = async (ok: () => boolean) => { for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); };

  it('answers Stop at once while the flow never plays, leaves no flow, and the start answers an error and does not bring the flow back', async () => {
    const fake = fakeStrom({ neverPlaying: true });
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: fake.strom, ...slow }));
    const set = (await create(app)).json();
    const start = app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    await until(() => fake.calls.filter((c) => c.path === '/api/flows' && c.method === 'GET').length >= 2);
    expect(fake.created).toHaveLength(1);

    const began = Date.now();
    const stop = await app.inject({ method: 'DELETE', url: `/api/v1/groups/${set.id}/playback` });
    expect(stop.statusCode).toBe(200);
    expect(stop.json()).toEqual({ running: false });
    expect(Date.now() - began).toBeLessThan(5000);
    expect(fake.created).toHaveLength(0);
    // Stop first, then delete (the cancelled start may repeat both, so only the first of each is compared).
    const own = fake.calls.filter((c) => /^\/api\/flows\/flow-1(\/stop)?$/.test(c.path) && c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
    expect(own.indexOf('POST /api/flows/flow-1/stop')).toBeGreaterThanOrEqual(0);
    expect(own.indexOf('POST /api/flows/flow-1/stop')).toBeLessThan(own.indexOf('DELETE /api/flows/flow-1'));

    const res = await start;
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/stopped while it was starting/);
    expect(Date.now() - began).toBeLessThan(5000);
    expect(fake.created).toHaveLength(0);
    expect(fake.calls.filter((c) => c.path === '/api/flows' && c.method === 'POST')).toHaveLength(1);
    expect(fake.calls.some((c) => c.method === 'PATCH')).toBe(false);
    expect((await app.inject(`/api/v1/groups/${set.id}/playback`)).json()).toEqual({ running: false });
  });

  it('leaves no flow when Stop comes before the start has created its flow', async () => {
    const fake = fakeStrom();
    const real = fake.strom.request.bind(fake.strom);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    let creating = false;
    (fake.strom as unknown as { request: typeof fake.strom.request }).request = async (path, init) => {
      if (path === '/api/flows' && init?.method === 'POST') { creating = true; await gate; }
      return real(path, init);
    };
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: fake.strom, ...slow }));
    const set = (await create(app)).json();
    const start = app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } });
    await until(() => creating);
    // The start is creating its flow: Stop finds none, answers, and the start takes the new one down when it sees the cancel.
    const stop = await app.inject({ method: 'DELETE', url: `/api/v1/groups/${set.id}/playback` });
    expect(stop.statusCode).toBe(200);
    release();
    const res = await start;
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/stopped while it was starting/);
    expect(fake.created).toHaveLength(0);
    expect(fake.calls.some((c) => c.path.endsWith('/start'))).toBe(false);
  });

  it('does not cancel a start begun after the Stop', async () => {
    const fake = fakeStrom();
    const app = await buildServer(base, fakeDb(), services(twoCameras(), { strom: fake.strom, ...slow }));
    const set = (await create(app)).json();
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/groups/${set.id}/playback` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: `/api/v1/replay-sets/${set.id}/playback`, payload: { srtUri: SRT } })).statusCode).toBe(200);
    expect(fake.created).toHaveLength(1);
  });
});
