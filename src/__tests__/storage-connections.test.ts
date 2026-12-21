import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CREDENTIAL_KEY_DOC_ID, CredentialCrypto, parseKey } from '../lib/credential-crypto.js';
import { loadConfig } from '../config.js';
import { checkEndpoint, isTrustedHost, parseTrustedHosts } from '../lib/url-guard.js';
import { buildServer } from '../server.js';
import { fakeDb, type FakeDb } from './fake-db.js';
import { FakeS3 } from './fake-s3.js';

const SECRET = 'S3cr3t-Key-0123456789';
const base = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };
const TRUSTED = ['127.0.0.1'];
const ENV_KEY = Buffer.alloc(32, 7).toString('base64');

let db: FakeDb;
let s3: FakeS3;
const apps: Awaited<ReturnType<typeof buildServer>>[] = [];

async function app(extra: Record<string, unknown> = {}, useDb: FakeDb = db) {
  const a = await buildServer({ ...base, trustedStorageHosts: TRUSTED, ...extra }, useDb, {});
  apps.push(a);
  return a;
}
const body = (over: Record<string, unknown> = {}) => ({ name: 'Archive MinIO', endpoint: s3.endpoint, useSsl: false, region: 'us-east-1', accessKey: 'AKIATEST', secretKey: SECRET, bucket: 'replays', prefix: 'clips', ...over });

beforeEach(async () => {
  db = fakeDb();
  s3 = new FakeS3({ AKIATEST: SECRET }, ['replays']);
  await s3.start();
});
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  await s3.stop();
});

async function create(a: Awaited<ReturnType<typeof app>>, over: Record<string, unknown> = {}) {
  const res = await a.inject({ method: 'POST', url: '/api/v1/storage-connections', payload: body(over) });
  return { res, json: res.json() as Record<string, unknown> };
}

describe('storage connections: CRUD and the secret', () => {
  it('creates, lists, gets, edits and deletes a connection, and no reply carries the secret', async () => {
    const a = await app();
    const { res, json } = await create(a);
    expect(res.statusCode).toBe(201);
    expect(json).toMatchObject({ name: 'Archive MinIO', endpoint: s3.endpoint, useSsl: false, region: 'us-east-1', accessKey: 'AKIATEST', secretKeySet: true, bucket: 'replays', prefix: 'clips/' });
    const id = json['id'] as string;
    const replies = [res.body];
    replies.push((await a.inject({ method: 'GET', url: '/api/v1/storage-connections' })).body);
    const got = await a.inject({ method: 'GET', url: `/api/v1/storage-connections/${id}` });
    expect(got.statusCode).toBe(200);
    replies.push(got.body);
    const patched = await a.inject({ method: 'PATCH', url: `/api/v1/storage-connections/${id}`, payload: { name: 'Renamed', secretKey: 'another-secret-value' } });
    expect(patched.json()).toMatchObject({ name: 'Renamed', secretKeySet: true });
    replies.push(patched.body);
    // A refusal and a validation error do not echo it either.
    replies.push((await a.inject({ method: 'POST', url: '/api/v1/storage-connections', payload: body({ name: '', secretKey: SECRET }) })).body);
    replies.push((await a.inject({ method: 'POST', url: '/api/v1/storage-connections', payload: body({ endpoint: '10.0.0.5:9000', name: 'x' }) })).body);
    replies.push((await a.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).body);
    for (const r of replies) expect(r).not.toMatch(/S3cr3t|another-secret|secretKeyEnc|encv1/);
    expect((await a.inject({ method: 'GET', url: '/api/v1/storage-connections' })).json()).toMatchObject({ connections: [{ name: 'Renamed' }] });
    expect((await a.inject({ method: 'DELETE', url: `/api/v1/storage-connections/${id}` })).statusCode).toBe(204);
    expect((await a.inject({ method: 'GET', url: '/api/v1/storage-connections' })).json()).toEqual({ connections: [] });
    expect((await a.inject({ method: 'GET', url: `/api/v1/storage-connections/${id}` })).statusCode).toBe(404);
  });

  it('keeps encv1 ciphertext in the record and never the plain secret', async () => {
    const a = await app();
    const { json } = await create(a);
    const stored = db.raw(json['id'] as string)!;
    expect(String(stored['secretKeyEnc'])).toMatch(/^encv1:/);
    expect(JSON.stringify(stored)).not.toContain(SECRET);
    expect(JSON.stringify(db.raw(CREDENTIAL_KEY_DOC_ID))).toContain('encryptionSecret');
  });

  it('keeps the old secret on a PATCH without one, and replaces it on a PATCH with one', async () => {
    const a = await app();
    const id = (await create(a)).json['id'] as string;
    const before = db.raw(id)!['secretKeyEnc'];
    await a.inject({ method: 'PATCH', url: `/api/v1/storage-connections/${id}`, payload: { region: 'eu-north-1', bucket: 'replays' } });
    expect(db.raw(id)!['secretKeyEnc']).toBe(before);
    // The old secret still signs: Test passes after a PATCH that left it alone (the region is only the signing scope).
    expect((await a.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).json()).toMatchObject({ ok: true });
    await a.inject({ method: 'PATCH', url: `/api/v1/storage-connections/${id}`, payload: { secretKey: 'wrong-new-secret' } });
    expect(db.raw(id)!['secretKeyEnc']).not.toBe(before);
    expect((await a.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).json().error).toMatch(/secret key was not accepted/i);
  });

  it('refuses a name that exists, a bad bucket and a prefix that climbs out', async () => {
    const a = await app();
    await create(a);
    expect((await create(a, { name: 'archive minio' })).res.statusCode).toBe(409);
    expect((await create(a, { name: 'b', bucket: 'A_B' })).res.statusCode).toBe(400);
    expect((await create(a, { name: 'c', prefix: '../x' })).res.statusCode).toBe(400);
  });
});

describe('storage connections: the secret is not in the log', () => {
  it('redacts the secret key field in a logged request body', async () => {
    const lines: string[] = [];
    const logStream = new Writable({ write(chunk, _enc, cb) { lines.push(String(chunk)); cb(); } });
    const a = await app({ logLevel: 'trace', logStream });
    await create(a);
    a.log.info({ req: { body: { secretKey: SECRET } }, body: { secretKey: SECRET }, other: { secretKey: SECRET } }, 'a body that is logged by mistake');
    const log = lines.join('');
    expect(log).toContain('a body that is logged by mistake');
    expect(log).toContain('[Redacted]');
    expect(log).not.toContain(SECRET);
  });
});

describe('storage connections: Test', () => {
  it('writes and deletes an object under the prefix against the fake S3', async () => {
    const a = await app();
    const id = (await create(a)).json['id'] as string;
    const res = await a.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` });
    expect(res.json()).toMatchObject({ ok: true });
    expect(s3.requests.map((r) => r.split(' ')[0])).toEqual(['PUT', 'DELETE']);
    expect(s3.requests[0]).toMatch(/^PUT \/replays\/clips\/open-replay-test-/);
    expect(s3.objects.size).toBe(0);
  });

  it('says so for a wrong secret key', async () => {
    const a = await app();
    const id = (await create(a, { secretKey: 'not-the-secret' })).json['id'] as string;
    const r = (await a.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).json();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/secret key was not accepted/i);
    expect(JSON.stringify(r)).not.toContain('not-the-secret');
  });

  it('says so for a wrong access key', async () => {
    const a = await app();
    const id = (await create(a, { accessKey: 'NOPE' })).json['id'] as string;
    expect((await a.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).json().error).toMatch(/access key is not known/i);
  });

  it('says so for a missing bucket', async () => {
    const a = await app();
    const id = (await create(a, { bucket: 'nobucket' })).json['id'] as string;
    const r = (await a.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).json();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/bucket nobucket does not exist \(NoSuchBucket\)/);
  });

  it('says so for an endpoint that does not answer', async () => {
    const a = await app();
    const id = (await create(a)).json['id'] as string;
    await s3.stop();
    const r = (await a.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).json();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/endpoint did not answer/i);
  });

  it('answers 404 for a connection that is not there', async () => {
    const a = await app();
    expect((await a.inject({ method: 'POST', url: '/api/v1/storage-connections/nope/test' })).statusCode).toBe(404);
  });
});

describe('storage connections: the key across restarts', () => {
  it('reuses the stored key in a new app on the same database, and the connection still passes Test', async () => {
    const first = await app();
    const id = (await create(first)).json['id'] as string;
    const keyDoc = JSON.stringify(db.raw(CREDENTIAL_KEY_DOC_ID));
    const second = await app();
    expect((await second.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).json()).toMatchObject({ ok: true });
    await create(second, { name: 'Second' });
    expect(JSON.stringify(db.raw(CREDENTIAL_KEY_DOC_ID))).toBe(keyDoc);
  });

  it('lets STORAGE_CONNECTION_KEY win over the stored key, and asks for the secret again when the key changed', async () => {
    const first = await app();
    const stored = (await create(first)).json['id'] as string;
    // Same database, the environment key now set: the record made under the stored key no longer decrypts.
    const second = await app({ storageConnectionKey: ENV_KEY });
    const r = (await second.inject({ method: 'POST', url: `/api/v1/storage-connections/${stored}/test` })).json();
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toMatch(/enter the secret key again/i);
    // A record made under the environment key passes, and the stored key was not used for it.
    const made = (await create(second, { name: 'Env keyed' })).json['id'] as string;
    expect(String(db.raw(made)!['secretKeyEnc'])).toMatch(/^encv1:/);
    expect(new CredentialCrypto(parseKey(ENV_KEY)).decrypt(String(db.raw(made)!['secretKeyEnc']))).toBe(SECRET);
    expect((await second.inject({ method: 'POST', url: `/api/v1/storage-connections/${made}/test` })).json()).toMatchObject({ ok: true });
    // Rotation: enter the secret again for the old record and it works under the new key.
    await second.inject({ method: 'PATCH', url: `/api/v1/storage-connections/${stored}`, payload: { secretKey: SECRET } });
    expect((await second.inject({ method: 'POST', url: `/api/v1/storage-connections/${stored}/test` })).json()).toMatchObject({ ok: true });
  });

  it('does not create a stored key when the environment key is set', async () => {
    const a = await app({ storageConnectionKey: ENV_KEY });
    await create(a);
    expect(db.raw(CREDENTIAL_KEY_DOC_ID)).toBeUndefined();
  });

  it('accepts a 32-byte key as base64 or hex and refuses any other', () => {
    expect(parseKey(Buffer.alloc(32, 1).toString('hex'))).toHaveLength(32);
    expect(parseKey(Buffer.alloc(32, 1).toString('base64'))).toHaveLength(32);
    expect(() => parseKey('short')).toThrow(/32 bytes/);
    expect(() => loadConfig({ COUCHDB_URL: 'http://x', STORAGE_CONNECTION_KEY: 'short' })).toThrow(/STORAGE_CONNECTION_KEY/);
    expect(loadConfig({ COUCHDB_URL: 'http://x' }).storageConnectionKey).toBeUndefined();
  });

  it('never decrypts plain text or a value made with another key', () => {
    const c = new CredentialCrypto(Buffer.alloc(32, 1));
    const other = new CredentialCrypto(Buffer.alloc(32, 2));
    expect(c.decrypt('plain')).toBeNull();
    expect(c.decrypt(other.encrypt('x'))).toBeNull();
    expect(c.decrypt(c.encrypt('x'))).toBe('x');
    expect(c.decrypt('encv1:AAAA')).toBeNull();
  });
});

describe('storage connections: the address guard', () => {
  it('refuses a private address with a message naming TRUSTED_STORAGE_HOSTS, and accepts it once listed', async () => {
    const closed = await app({ trustedStorageHosts: [] });
    const refused = await create(closed);
    expect(refused.res.statusCode).toBe(400);
    expect(refused.json['error']).toMatch(/TRUSTED_STORAGE_HOSTS/);
    expect((await app({ trustedStorageHosts: ['127.0.0.0/8'] }).then((a) => create(a))).res.statusCode).toBe(201);
  });

  it('refuses on edit, and on Test when the allowlist no longer lists the host', async () => {
    const open = await app();
    const id = (await create(open)).json['id'] as string;
    const patch = await open.inject({ method: 'PATCH', url: `/api/v1/storage-connections/${id}`, payload: { endpoint: '192.168.1.10:9000' } });
    expect(patch.statusCode).toBe(400);
    expect(patch.json().error).toMatch(/TRUSTED_STORAGE_HOSTS/);
    const closed = await app({ trustedStorageHosts: [] });
    const r = (await closed.inject({ method: 'POST', url: `/api/v1/storage-connections/${id}/test` })).json();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/TRUSTED_STORAGE_HOSTS/);
    expect(s3.requests).toHaveLength(0);
  });

  it('blocks the private forms, localhost, the metadata names and numeric spellings of loopback', () => {
    for (const e of ['127.0.0.1:9000', '10.1.2.3', '172.16.0.1', '192.168.0.9', '169.254.169.254', '0.0.0.0', '[::1]:9000', '[fd00::1]', '[fe80::1]', '[::ffff:169.254.169.254]', 'localhost:9000', 'LOCALHOST.', 'a.localhost', 'metadata.google.internal', '2130706433', '0x7f.1', 'http://127.0.0.1:9000/']) {
      expect(checkEndpoint(e, true, []), e).toMatchObject({ error: expect.stringContaining('TRUSTED_STORAGE_HOSTS') });
    }
    for (const e of ['s3.amazonaws.com', 'minio.example.com:9000', 'https://play.min.io', '8.8.8.8:9000']) expect(checkEndpoint(e, true, []), e).toHaveProperty('endpoint');
  });

  it('refuses an endpoint with user info or a path, and keeps a port that is the default of http', () => {
    for (const e of ['user@host', 'host/path', 'host?x=1', 'a b']) expect(checkEndpoint(e, true, []), e).toHaveProperty('error');
    expect(checkEndpoint('https://minio.example.com:80', false, [])).toEqual({ endpoint: 'minio.example.com:80', useSsl: true });
    expect(checkEndpoint('http://minio.example.com', true, [])).toEqual({ endpoint: 'minio.example.com', useSsl: false });
  });

  it('matches bare IPs and CIDRs, v4 and v6 and v4-mapped, and nothing malformed', () => {
    expect(isTrustedHost('10.2.3.4', ['10.0.0.0/8'])).toBe(true);
    expect(isTrustedHost('11.2.3.4', ['10.0.0.0/8'])).toBe(false);
    expect(isTrustedHost('10.2.3.4', ['10.2.3.4'])).toBe(true);
    expect(isTrustedHost('[::ffff:192.168.1.5]', ['192.168.1.0/24'])).toBe(true);
    expect(isTrustedHost('fd00::5', ['fd00::/8'])).toBe(true);
    expect(isTrustedHost('fe80::5', ['fd00::/8'])).toBe(false);
    expect(isTrustedHost('minio.local', ['minio.local'])).toBe(false);
    expect(isTrustedHost('10.2.3.4', ['10.0.0.0/99', 'garbage', ''])).toBe(false);
  });

  it('reads TRUSTED_STORAGE_HOSTS as a list and refuses a typo at start', () => {
    expect(parseTrustedHosts(' 10.0.0.0/8, 127.0.0.1 ,fd00::/8')).toEqual(['10.0.0.0/8', '127.0.0.1', 'fd00::/8']);
    expect(parseTrustedHosts(undefined)).toEqual([]);
    expect(() => parseTrustedHosts('minio.local')).toThrow(/TRUSTED_STORAGE_HOSTS/);
    expect(() => parseTrustedHosts('10.0.0.0/40')).toThrow(/TRUSTED_STORAGE_HOSTS/);
    expect(loadConfig({ COUCHDB_URL: 'http://x', TRUSTED_STORAGE_HOSTS: '10.0.0.0/8' }).trustedStorageHosts).toEqual(['10.0.0.0/8']);
  });
});
