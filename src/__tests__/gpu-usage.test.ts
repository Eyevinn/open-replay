import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gpuHourId, type Db, type GpuHourDoc } from '../db/index.js';
import { buildMetrics } from '../lib/gpu-usage.js';
import { buildServer } from '../server.js';

/** In-memory nano stand-in: equality selectors, and `limit` with a `bookmark` (an offset) like CouchDB, whose default page is 25. */
function fakeDb(opts: { failFind?: boolean } = {}) {
  const docsMap = new Map<string, Record<string, unknown>>();
  const finds: unknown[] = [];
  const docs = {
    config: { db: 'test' },
    insert: async (doc: Record<string, unknown>) => {
      docsMap.set(doc['_id'] as string, doc);
      return { ok: true };
    },
    find: async ({ selector, limit = 25, bookmark }: { selector: Record<string, unknown>; limit?: number; bookmark?: string }) => {
      finds.push(selector);
      if (opts.failFind) throw new Error('couch is down');
      const all = [...docsMap.values()].filter((d) => Object.entries(selector).every(([k, v]) => d[k] === v));
      const from = bookmark ? Number(bookmark) : 0;
      return { docs: all.slice(from, from + limit), bookmark: String(from + limit) };
    },
  };
  return { db: { server: { db: { get: async () => ({}) } }, docs } as unknown as Db, seed: (...b: GpuHourDoc[]) => b.forEach((d) => docs.insert(d as unknown as Record<string, unknown>)), finds };
}

const bucket = (hour: string, resource = 'set-a', seconds = 100, gpuPool = 'fra-1', gpuClass = 'shared'): GpuHourDoc =>
  ({ _id: gpuHourId(hour, resource), type: 'gpu-hour', hour, resource, gpuPool, gpuClass, seconds });

const NOW = '2026-10-13T14:07:12.000Z';
const on = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent', gpuPool: 'fra-1', gpuClass: 'shared' };
const off = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => vi.useRealTimers());

const HELP = '# HELP osc_gpu_seconds_total Shared GPU time consumed, in seconds.\n# TYPE osc_gpu_seconds_total counter\n';
const ACTIVE_HELP = '# HELP osc_gpu_active Number of GPU-consuming workloads running right now.\n# TYPE osc_gpu_active gauge\n';

describe('GET /api/v1/usage/gpu', () => {
  it('with metering off answers zero without reading the store', async () => {
    const { db, seed, finds } = fakeDb();
    seed(bucket('2026-10-13T13:00:00.000Z'));
    const res = await (await buildServer(off, db)).inject('/api/v1/usage/gpu');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ standard: 'osc-gpu-usage/v1', service: 'eyevinn-open-replay', basis: 'allocation', generatedAt: '2026-10-13T14:07:12.000Z', settledThrough: '2026-10-13T14:00:00.000Z', hours: [] });
    expect(finds).toEqual([]);
  });

  it('lists closed buckets, never the current hour, with settledThrough at the top of the hour', async () => {
    const { db, seed } = fakeDb();
    seed(bucket('2026-10-13T13:00:00.000Z', 'set-a', 3180), bucket('2026-10-13T12:00:00.000Z', 'set-b', 60), bucket('2026-10-13T14:00:00.000Z', 'set-a', 400));
    const body = (await (await buildServer(on, db)).inject('/api/v1/usage/gpu')).json();
    expect(body.settledThrough).toBe('2026-10-13T14:00:00.000Z');
    expect(body.hours).toEqual([
      { hour: '2026-10-13T12:00:00.000Z', tenantId: 'unattributed', resource: 'set-b', gpuPool: 'fra-1', gpuClass: 'shared', seconds: 60 },
      { hour: '2026-10-13T13:00:00.000Z', tenantId: 'unattributed', resource: 'set-a', gpuPool: 'fra-1', gpuClass: 'shared', seconds: 3180 },
    ]);
  });

  it('lists a bucket as soon as its hour has ended', async () => {
    vi.setSystemTime(new Date('2026-10-13T14:00:00.000Z'));
    const { db, seed } = fakeDb();
    seed(bucket('2026-10-13T13:00:00.000Z'), bucket('2026-10-13T14:00:00.000Z'));
    const body = (await (await buildServer(on, db)).inject('/api/v1/usage/gpu')).json();
    expect(body.hours.map((h: { hour: string }) => h.hour)).toEqual(['2026-10-13T13:00:00.000Z']);
  });

  it('since keeps only hours strictly after it, and a malformed value is 400', async () => {
    const { db, seed } = fakeDb();
    seed(bucket('2026-10-13T11:00:00.000Z'), bucket('2026-10-13T12:00:00.000Z'), bucket('2026-10-13T13:00:00.000Z'));
    const app = await buildServer(on, db);
    const hours = async (q: string) => (await app.inject(`/api/v1/usage/gpu?since=${q}`)).json().hours.map((h: { hour: string }) => h.hour);
    expect(await hours('2026-10-13T12:00:00Z')).toEqual(['2026-10-13T13:00:00.000Z']);
    expect(await hours('2026-10-13T11:59:59Z')).toEqual(['2026-10-13T12:00:00.000Z', '2026-10-13T13:00:00.000Z']);
    for (const bad of ['yesterday', '2026-10-13', '1760000000', '2026-13-45T00:00:00Z']) {
      expect((await app.inject(`/api/v1/usage/gpu?since=${bad}`)).statusCode, bad).toBe(400);
    }
    expect((await (await buildServer(off, db)).inject('/api/v1/usage/gpu?since=nope')).statusCode).toBe(400);
  });

  it('answers 503 when the store cannot be read', async () => {
    const res = await (await buildServer(on, fakeDb({ failFind: true }).db)).inject('/api/v1/usage/gpu');
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toMatch(/could not be read/);
  });

  it('returns every bucket, not CouchDB\'s first 25', async () => {
    const { db, seed } = fakeDb();
    const t0 = Date.parse('2026-08-01T00:00:00.000Z');
    seed(...Array.from({ length: 1230 }, (_, i) => bucket(new Date(t0 + i * 3_600_000).toISOString(), `set-${i % 3}`)));
    const body = (await (await buildServer(on, db)).inject('/api/v1/usage/gpu')).json();
    expect(body.hours).toHaveLength(1230);
  });

  it('is behind the key when API_KEY is set', async () => {
    const { db } = fakeDb();
    const app = await buildServer({ ...on, apiKey: 'sekret' }, db);
    expect((await app.inject('/api/v1/usage/gpu')).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/v1/usage/gpu', headers: { authorization: 'Bearer wrong' } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/v1/usage/gpu', headers: { authorization: 'Bearer sekret' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/usage/gpu', headers: { 'x-api-key': 'sekret' } })).statusCode).toBe(200);
  });
});

describe('GET /metrics', () => {
  it('with metering off has the header lines and no samples, and does not read the store', async () => {
    const { db, seed, finds } = fakeDb();
    seed(bucket('2026-10-13T13:00:00.000Z'));
    const res = await (await buildServer(off, db)).inject('/metrics');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
    expect(res.body).toBe(HELP + ACTIVE_HELP);
    expect(finds).toEqual([]);
  });

  it('with metering on and no buckets has the headers and osc_gpu_active 0', async () => {
    const res = await (await buildServer(on, fakeDb().db)).inject('/metrics');
    expect(res.body).toBe(`${HELP}${ACTIVE_HELP}osc_gpu_active{tenant="unattributed",gpu_pool="fra-1"} 0\n`);
  });

  it('sums the stored buckets per resource', async () => {
    const { db, seed } = fakeDb();
    seed(bucket('2026-10-13T12:00:00.000Z', 'set-a', 3600), bucket('2026-10-13T13:00:00.000Z', 'set-a', 1821), bucket('2026-10-13T13:00:00.000Z', 'set-b', 60));
    const res = await (await buildServer(on, db)).inject('/metrics');
    expect(res.body).toBe(
      `${HELP}`
      + 'osc_gpu_seconds_total{tenant="unattributed",resource="set-a",gpu_pool="fra-1",gpu_class="shared"} 5421\n'
      + 'osc_gpu_seconds_total{tenant="unattributed",resource="set-b",gpu_pool="fra-1",gpu_class="shared"} 60\n'
      + `${ACTIVE_HELP}osc_gpu_active{tenant="unattributed",gpu_pool="fra-1"} 0\n`,
    );
  });

  it('answers 503 when the store cannot be read, not zero', async () => {
    expect((await (await buildServer(on, fakeDb({ failFind: true }).db)).inject('/metrics')).statusCode).toBe(503);
  });

  it('is behind the key when API_KEY is set', async () => {
    const app = await buildServer({ ...on, apiKey: 'sekret' }, fakeDb().db);
    expect((await app.inject('/metrics')).statusCode).toBe(401);
    expect((await app.inject({ url: '/metrics', headers: { authorization: 'Bearer sekret' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/metrics', headers: { 'x-api-key': 'sekret' } })).statusCode).toBe(200);
    // Metering off is still behind the key.
    expect((await (await buildServer({ ...off, apiKey: 'sekret' }, fakeDb().db)).inject('/metrics')).statusCode).toBe(401);
  });

  it('is answered by the API, not the Studio', async () => {
    const studioDir = mkdtempSync(join(tmpdir(), 'studio-'));
    writeFileSync(join(studioDir, 'index.html'), '<html>studio</html>');
    const app = await buildServer({ ...on, studioDir }, fakeDb().db);
    const res = await app.inject('/metrics');
    expect(res.body).toContain('# TYPE osc_gpu_seconds_total counter');
    expect(res.body).not.toContain('studio');
    expect((await app.inject('/index.html')).body).toContain('studio');
  });
});

describe('buildMetrics', () => {
  it('takes the current hour and the active count from the caller, and escapes labels', () => {
    const text = buildMetrics([bucket('2026-10-13T13:00:00.000Z', 'a"b\\c', 10)], { gpuPool: 'fra-1', gpuClass: 'shared' }, { liveSeconds: new Map([['a"b\\c', 5], ['new', 7]]), active: 2 });
    expect(text).toBe(
      `${HELP}`
      + 'osc_gpu_seconds_total{tenant="unattributed",resource="a\\"b\\\\c",gpu_pool="fra-1",gpu_class="shared"} 15\n'
      + 'osc_gpu_seconds_total{tenant="unattributed",resource="new",gpu_pool="fra-1",gpu_class="shared"} 7\n'
      + `${ACTIVE_HELP}osc_gpu_active{tenant="unattributed",gpu_pool="fra-1"} 2\n`,
    );
  });
});
