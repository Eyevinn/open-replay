import { afterEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { gatewayUrlOf } from '../lib/tams-connections.js';
import { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';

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
    find: async ({ selector, sort }: { selector: Record<string, unknown>; sort?: Record<string, string>[] }) => {
      // CouchDB refuses a sort that mixes directions; the fake must too, or a test passes where the real database fails.
      if (new Set((sort ?? []).flatMap((x) => Object.values(x))).size > 1) throw err(400);
      return { docs: [...docsMap.values()].filter((d) => Object.entries(selector).every(([k, v]) => (typeof v === 'object' && v !== null ? true : d[k] === v))) };
    },
  };
  return { server: { db: { get: async () => ({}) } }, docs } as unknown as Db;
}

const base = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };
const DEFAULT_URL = 'https://acme-tams.eyevinn-tams-gateway.auto.prod.osaas.io';
const OTHER_URL = 'https://olivedev-store.eyevinn-tams-gateway.auto.prod-se.osaas.io';
const services = () => ({ tams: new TamsClient({ url: DEFAULT_URL, serviceId: 'eyevinn-tams-gateway', accessToken: 'tok' }), oscAccessToken: 'tok' });

const fetched: string[] = [];
const realFetch = globalThis.fetch;
/** The token service answers, a gateway answers with `flows`, or with `status` when it is not 200. */
function mockGateways(opts: { status?: number; flows?: unknown[] } = {}) {
  fetched.length = 0;
  globalThis.fetch = (async (url: string) => {
    fetched.push(String(url));
    if (String(url).includes('token.svc')) return new Response(JSON.stringify({ token: 't', expiry: Math.floor(Date.now() / 1000) + 600 }), { status: 200 });
    return new Response(JSON.stringify(opts.flows ?? []), { status: opts.status ?? 200 });
  }) as unknown as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('gatewayUrlOf', () => {
  it('accepts an https OSC gateway of the service, in any region, and drops a trailing slash', () => {
    expect(gatewayUrlOf(OTHER_URL + '/', 'eyevinn-tams-gateway')).toEqual({ url: OTHER_URL });
    expect(gatewayUrlOf(DEFAULT_URL, 'eyevinn-tams-gateway')).toEqual({ url: DEFAULT_URL });
  });

  it.each([
    ['http://acme-tams.eyevinn-tams-gateway.auto.prod.osaas.io', 'https'],
    ['https://user:pw@acme-tams.eyevinn-tams-gateway.auto.prod.osaas.io', 'user name'],
    ['https://acme-tams.eyevinn-tams-gateway.auto.prod.osaas.io/flows', 'path'],
    ['https://acme-tams.eyevinn-tams-gateway.auto.prod.osaas.io/?x=1', 'query'],
    ['https://example.com', 'OSC gateway'],
    ['https://acme-tams.eyevinn-tams-gateway.auto.prod.osaas.io.attacker.com', 'OSC gateway'],
    ['https://acme-tams.eyevinn-tams-gateway.osaas.io', 'OSC gateway'],
    ['https://acme-tams.some-other-service.auto.prod.osaas.io', 'OSC gateway'],
    ['https://eyevinn-tams-gateway.auto.prod.osaas.io', 'OSC gateway'],
    ['not a url', 'web address'],
  ])('refuses %s', (url, why) => {
    const r = gatewayUrlOf(url, 'eyevinn-tams-gateway');
    expect('error' in r && r.error).toContain(why);
  });
});

describe('the connection routes', () => {
  const post = (app: Awaited<ReturnType<typeof buildServer>>, payload: object) => app.inject({ method: 'POST', url: '/api/v1/tams-connections', payload });

  it('lists the Default one from the environment, read-only, and the ones added', async () => {
    const app = await buildServer(base, fakeDb(), services());
    expect((await app.inject('/api/v1/tams-connections')).json().connections).toEqual([{ id: 'default', name: 'Default', gatewayUrl: DEFAULT_URL, oscServiceId: 'eyevinn-tams-gateway', readOnly: true, createdAt: null }]);
    const made = await post(app, { name: 'Dev store', gatewayUrl: OTHER_URL });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ name: 'Dev store', gatewayUrl: OTHER_URL, readOnly: false });
    expect((await app.inject('/api/v1/tams-connections')).json().connections.map((c: { name: string }) => c.name)).toEqual(['Default', 'Dev store']);
  });

  it('lists only the added ones when no store is set in the environment', async () => {
    const app = await buildServer(base, fakeDb(), {});
    expect((await app.inject('/api/v1/tams-connections')).json().connections).toEqual([]);
  });

  it('refuses an address that is not an OSC gateway, and a name that is taken', async () => {
    const app = await buildServer(base, fakeDb(), services());
    expect((await post(app, { name: 'Evil', gatewayUrl: 'https://example.com' })).statusCode).toBe(400);
    expect((await post(app, { name: 'Dev store', gatewayUrl: OTHER_URL })).statusCode).toBe(201);
    const dup = await post(app, { name: 'dev STORE', gatewayUrl: OTHER_URL });
    expect(dup.statusCode).toBe(409);
    expect((await post(app, { name: 'Default', gatewayUrl: OTHER_URL })).statusCode).toBe(409);
  });

  it('renames a connection, never the Default, and deletes one that no replay uses', async () => {
    const app = await buildServer(base, fakeDb(), services());
    const id = (await post(app, { name: 'Dev store', gatewayUrl: OTHER_URL })).json().id;
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/tams-connections/${id}`, payload: { name: 'Shared dev' } })).json().name).toBe('Shared dev');
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/tams-connections/default', payload: { name: 'X' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/tams-connections/default' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/tams-connections/${id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/tams-connections/${id}` })).statusCode).toBe(404);
  });

  it('tests a connection by reading its gateway with the token, and says why it failed', async () => {
    const app = await buildServer(base, fakeDb(), services());
    const id = (await post(app, { name: 'Dev store', gatewayUrl: OTHER_URL })).json().id;
    mockGateways();
    const ok = (await app.inject({ method: 'POST', url: `/api/v1/tams-connections/${id}/test` })).json();
    expect(ok.ok).toBe(true);
    expect(fetched.some((u) => u.startsWith(`${OTHER_URL}/flows`))).toBe(true);
    mockGateways({ status: 403 });
    const bad = (await app.inject({ method: 'POST', url: `/api/v1/tams-connections/${id}/test` })).json();
    expect(bad).toMatchObject({ ok: false });
    expect(bad.error).toContain('403');
    expect((await app.inject({ method: 'POST', url: '/api/v1/tams-connections/nope/test' })).statusCode).toBe(404);
  });

  it('sends the token only to the host of the connection', async () => {
    const app = await buildServer(base, fakeDb(), services());
    const id = (await post(app, { name: 'Dev store', gatewayUrl: OTHER_URL })).json().id;
    mockGateways();
    await app.inject({ method: 'POST', url: `/api/v1/tams-connections/${id}/test` });
    expect(fetched.filter((u) => !u.includes('token.svc')).every((u) => u.startsWith(OTHER_URL))).toBe(true);
  });
});

describe('streams and replays on a connection', () => {
  const connect = async (app: Awaited<ReturnType<typeof buildServer>>) =>
    (await app.inject({ method: 'POST', url: '/api/v1/tams-connections', payload: { name: 'Dev store', gatewayUrl: OTHER_URL } })).json().id as string;

  it('lists the streams of the connection asked for, and of the Default without one', async () => {
    const app = await buildServer(base, fakeDb(), services());
    const id = await connect(app);
    mockGateways();
    await app.inject(`/api/v1/streams?connection=${id}`);
    expect(fetched.filter((u) => !u.includes('token.svc')).every((u) => u.startsWith(OTHER_URL))).toBe(true);
    mockGateways();
    await app.inject('/api/v1/streams');
    expect(fetched.filter((u) => !u.includes('token.svc')).every((u) => u.startsWith(DEFAULT_URL))).toBe(true);
    expect((await app.inject('/api/v1/streams?connection=nope')).statusCode).toBe(503);
  });

  it('makes a replay on a connection, remembers it and the gateway host, and reads that store when it checks', async () => {
    const app = await buildServer(base, fakeDb(), services());
    const id = await connect(app);
    mockGateways({ flows: [] });
    const made = await app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup', selector: { kind: 'tags', tags: ['a=b'] }, connectionId: id } });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ connectionId: id, gateway: new URL(OTHER_URL).host });
    mockGateways({ flows: [] });
    const checked = await app.inject({ method: 'POST', url: `/api/v1/replay-sets/${made.json().id}/resolve` });
    expect(checked.statusCode).toBe(200);
    expect(fetched.filter((u) => !u.includes('token.svc')).every((u) => u.startsWith(OTHER_URL))).toBe(true);
  });

  it('makes a replay without a connection on the Default, and refuses a connection that does not exist', async () => {
    const app = await buildServer(base, fakeDb(), services());
    const made = await app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup', selector: { kind: 'tags', tags: ['a=b'] } } });
    expect(made.json().connectionId).toBeUndefined();
    expect(made.json().gateway).toBe(new URL(DEFAULT_URL).host);
    const bad = await app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup', selector: { kind: 'tags', tags: ['a=b'] }, connectionId: 'nope' } });
    expect(bad.statusCode).toBe(400);
  });

  it('refuses to delete a connection while a replay is made on it', async () => {
    const app = await buildServer(base, fakeDb(), services());
    const id = await connect(app);
    await app.inject({ method: 'POST', url: '/api/v1/replay-sets', payload: { name: 'Cup', selector: { kind: 'tags', tags: ['a=b'] }, connectionId: id } });
    const res = await app.inject({ method: 'DELETE', url: `/api/v1/tams-connections/${id}` });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('1 replay is made on this connection');
  });
});
