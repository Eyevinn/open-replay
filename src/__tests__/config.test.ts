import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { couchdbUrl, loadConfig } from '../config.js';
import type { Db } from '../db/index.js';
import { buildServer } from '../server.js';

const env = (extra: Record<string, string> = {}) => ({ COUCHDB_URL: 'http://couch:5984', ...extra }) as NodeJS.ProcessEnv;

describe('couchdbUrl', () => {
  it('puts the user and password into the address, encoded', () => {
    expect(couchdbUrl('http://couch:5984', 'admin', 'p@ss/word')).toBe('http://admin:p%40ss%2Fword@couch:5984');
  });
  it('leaves an address alone when there are no credentials, or when it already has them', () => {
    expect(couchdbUrl('http://couch:5984', undefined, undefined)).toBe('http://couch:5984');
    expect(couchdbUrl('http://a:b@couch:5984', 'admin', 'other')).toBe('http://a:b@couch:5984');
  });
  it('wants the user and the password together', () => {
    expect(() => couchdbUrl('http://couch:5984', 'admin', undefined)).toThrow(/together/);
  });
});

describe('PUBLIC_URL', () => {
  it('is optional, loses a trailing slash, and must be an http(s) address', () => {
    expect(loadConfig(env()).publicUrl).toBeUndefined();
    expect(loadConfig(env({ PUBLIC_URL: 'https://open-replay.example.com/' })).publicUrl).toBe('https://open-replay.example.com');
    expect(() => loadConfig(env({ PUBLIC_URL: 'open-replay.example.com' }))).toThrow(/PUBLIC_URL/);
    expect(() => loadConfig(env({ PUBLIC_URL: 'ftp://example.com' }))).toThrow(/PUBLIC_URL/);
    expect(() => loadConfig(env({ PUBLIC_URL: 'https://example.com/?x=1' }))).toThrow(/PUBLIC_URL/);
  });
});

describe('loadConfig', () => {
  it('needs only the database; everything else is optional', () => {
    const c = loadConfig(env());
    expect(c).toMatchObject({ port: 3000, couchdbName: 'open-replay', tamsUrl: undefined, stromUrl: undefined, apiKey: undefined, oscAccessToken: undefined, encoderPreference: 'auto' });
    expect(() => loadConfig({} as NodeJS.ProcessEnv)).toThrow(/COUCHDB_URL/);
  });

  it('does not insist on an API key in production: OSC closes the instance, and the Studio sends no key', () => {
    expect(loadConfig(env({ NODE_ENV: 'production' })).apiKey).toBeUndefined();
    expect(loadConfig(env({ NODE_ENV: 'production', API_KEY: 'k' })).apiKey).toBe('k');
  });

  it('has no TAMS_SERVICE_ID setting any more', () => {
    expect(loadConfig(env({ TAMS_SERVICE_ID: 'something-else' }))).not.toHaveProperty('tamsServiceId');
  });

  it('builds the database address from separate credentials', () => {
    expect(loadConfig(env({ COUCHDB_USER: 'admin', COUCHDB_PASSWORD: 'pw' })).couchdbUrl).toBe('http://admin:pw@couch:5984');
  });

  it('plays 2000 ms behind live unless told otherwise, and lets Strom choose on auto', () => {
    expect(loadConfig(env({})).liveMarginMs).toBe(2000);
    expect(loadConfig(env({ REPLAY_LIVE_MARGIN_MS: '1500' })).liveMarginMs).toBe(1500);
    expect(loadConfig(env({ REPLAY_LIVE_MARGIN_MS: 'auto' })).liveMarginMs).toBeUndefined();
  });

  it('refuses a bad margin or encoder', () => {
    expect(() => loadConfig(env({ REPLAY_LIVE_MARGIN_MS: '-1' }))).toThrow(/REPLAY_LIVE_MARGIN_MS/);
    expect(() => loadConfig(env({ ENCODER_PREFERENCE: 'gpu' }))).toThrow(/ENCODER_PREFERENCE/);
  });
});

describe('serving the Studio', () => {
  const db = { server: { db: { get: async () => ({}) } }, docs: { config: { db: 'test' } } } as unknown as Db;
  const base = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };

  it('serves the built Studio at /index.html, and / redirects there, next to the API when the folder is there, and the API paths still win', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-'));
    writeFileSync(join(dir, 'index.html'), '<title>Open Replay Studio</title>');
    const app = await buildServer({ ...base, studioDir: dir }, db);
    const root = await app.inject('/');
    expect(root.statusCode).toBe(302);
    expect(root.headers.location).toBe('/index.html');
    const page = await app.inject('/index.html');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Open Replay Studio');
    expect((await app.inject('/health')).statusCode).toBe(200);
    expect((await app.inject('/api/v1/nothing')).statusCode).toBe(404);
  });

  it('serves nothing at / without the folder', async () => {
    const app = await buildServer(base, db);
    expect((await app.inject('/')).statusCode).toBe(404);
  });
});

describe('GPU metering settings', () => {
  it('is off without GPU_POOL, and the class defaults to shared', () => {
    const c = loadConfig(env());
    expect(c.gpuPool).toBeUndefined();
    expect(c.gpuClass).toBe('shared');
    expect(loadConfig(env({ GPU_POOL: 'fra-1', GPU_CLASS: 'dedicated' }))).toMatchObject({ gpuPool: 'fra-1', gpuClass: 'dedicated' });
  });
});
