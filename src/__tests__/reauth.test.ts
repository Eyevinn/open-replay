import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';

const realFetch = globalThis.fetch;
const PAT = 'pat-secret-value';
let exchanges: { url: string; headers: Record<string, string>; body: unknown }[] = [];
let tokenCounter = 0;
let failing = false;
beforeEach(() => {
  exchanges = [];
  tokenCounter = 0;
  failing = false;
  globalThis.fetch = (async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
    exchanges.push({ url: String(url), headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : undefined });
    if (failing) return new Response('nope', { status: 500 });
    tokenCounter++;
    return new Response(JSON.stringify({ token: `sat-${tokenCounter}`, expiry: Math.floor(Date.now() / 1000) + 3600 }), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const app = async (apiKey?: string, oscAccessToken?: string) =>
  buildServer({ apiKey, corsOrigin: undefined, logLevel: 'silent' }, {} as Db, oscAccessToken ? { oscAccessToken } : {});

describe('GET /api/v1/reauth', () => {
  it('gets a fresh token each time and sets it as the service cookie, never in the body', async () => {
    const a = await app(undefined, PAT);
    const first = await a.inject({ method: 'GET', url: '/api/v1/reauth' });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ renewed: true });
    expect(first.headers['set-cookie']).toBe('eyevinn-open-replay.prod.sat=Bearer sat-1; Path=/; Max-Age=7200; HttpOnly; Secure; SameSite=Strict');
    expect(first.body).not.toContain('sat-1');
    const second = await a.inject({ method: 'GET', url: '/api/v1/reauth' });
    expect(second.headers['set-cookie']).toContain('Bearer sat-2;');
    expect(exchanges).toHaveLength(2);
    expect(exchanges[0]!.body).toEqual({ serviceId: 'eyevinn-open-replay' });
    expect(exchanges[0]!.headers['x-pat-jwt']).toBe(`Bearer ${PAT}`);
    await a.close();
  });

  it('answers renewed: false without a cookie when there is no OSC access token', async () => {
    const a = await app();
    const res = await a.inject({ method: 'GET', url: '/api/v1/reauth' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ renewed: false });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(exchanges).toHaveLength(0);
    await a.close();
  });

  it('answers 502 with no cookie and no token or address when the token service keeps failing', async () => {
    failing = true;
    const a = await app(undefined, PAT);
    const res = await a.inject({ method: 'GET', url: '/api/v1/reauth' });
    expect(res.statusCode).toBe(502);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body).not.toContain(PAT);
    expect(res.body).not.toContain('osaas.io');
    expect(res.body).not.toContain('token.svc');
    expect(exchanges).toHaveLength(5);
    await a.close();
  }, 15_000);

  it('is behind the API key', async () => {
    const a = await app('k3y', PAT);
    const denied = await a.inject({ method: 'GET', url: '/api/v1/reauth' });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers['set-cookie']).toBeUndefined();
    expect(exchanges).toHaveLength(0);
    const ok = await a.inject({ method: 'GET', url: '/api/v1/reauth', headers: { 'x-api-key': 'k3y' } });
    expect(ok.statusCode).toBe(200);
    await a.close();
  });
});

describe('TamsClient with the shared token exchange', () => {
  it('exchanges once and caches the token', async () => {
    const c = new TamsClient({ url: 'https://t.eyevinn-tams-gateway.auto.prod.osaas.io', serviceId: 'eyevinn-tams-gateway', accessToken: PAT });
    await c.get('/flows');
    await c.get('/flows');
    const tokenCalls = exchanges.filter((e) => e.url.includes('/servicetoken'));
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0]!.body).toEqual({ serviceId: 'eyevinn-tams-gateway' });
    const gets = exchanges.filter((e) => e.url.includes('/flows'));
    expect(gets[0]!.headers['x-jwt']).toBe('Bearer sat-1');
  });
});
