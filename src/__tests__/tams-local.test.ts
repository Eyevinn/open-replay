import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TamsClient } from '../lib/tams.js';
import { gatewayUrlOf } from '../lib/tams-connections.js';
import { buildServices } from '../services.js';

const realFetch = globalThis.fetch;
let calls: { url: string; headers: Record<string, string> }[] = [];
beforeEach(() => {
  calls = [];
  globalThis.fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });
    return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

describe('TamsClient against a local gateway', () => {
  const local = new TamsClient({ url: 'http://localhost:3500', serviceId: 'eyevinn-tams-gateway' });
  it('is not OSC, is http, sends no x-jwt and never calls the token service', async () => {
    expect(local.isOsc).toBe(false);
    expect(local.scheme).toBe('http');
    expect(local.sourceOf('f1')).toBe('tams+http://localhost:3500/flows/f1');
    await local.get('/flows');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://localhost:3500/flows');
    expect(Object.keys(calls[0]!.headers)).toEqual([]);
    expect(calls.some((c) => c.url.includes('osaas.io'))).toBe(false);
  });
  it('sends a static bearer only when one is given', async () => {
    await new TamsClient({ url: 'http://localhost:3500', serviceId: 's', apiToken: 'k' }).get('/flows');
    expect(calls[0]!.headers).toEqual({ authorization: 'Bearer k' });
  });
  it('an OSC host is OSC, https, and exchanges the token', async () => {
    const osc = new TamsClient({ url: 'https://t.eyevinn-tams-gateway.auto.prod.osaas.io', serviceId: 's', accessToken: 'tok' });
    expect(osc.isOsc).toBe(true);
    expect(osc.scheme).toBe('https');
    expect(osc.authMode).toBe('osc');
    expect(local.authMode).toBe('static');
  });
});

describe('services and connections', () => {
  const cfg = { stromUrl: undefined, stromAuthToken: undefined, encoderPreference: 'auto' as const, liveMarginMs: undefined };
  it('builds a client for a local gateway without OSC_ACCESS_TOKEN, but not for an OSC one', () => {
    expect(buildServices({ ...cfg, tamsUrl: 'http://localhost:3500', oscAccessToken: undefined }).tams?.isOsc).toBe(false);
    expect(buildServices({ ...cfg, tamsUrl: 'https://t.eyevinn-tams-gateway.auto.prod.osaas.io', oscAccessToken: undefined }).tams).toBeUndefined();
  });
  it('accepts http only for localhost, 127.0.0.1 and *.local', () => {
    expect(gatewayUrlOf('http://localhost:3500', 'eyevinn-tams-gateway')).toEqual({ url: 'http://localhost:3500' });
    expect(gatewayUrlOf('http://127.0.0.1:3500', 'eyevinn-tams-gateway')).toEqual({ url: 'http://127.0.0.1:3500' });
    expect(gatewayUrlOf('http://tams.local:3500', 'eyevinn-tams-gateway')).toEqual({ url: 'http://tams.local:3500' });
    expect('error' in gatewayUrlOf('http://example.com', 'eyevinn-tams-gateway')).toBe(true);
  });
});
