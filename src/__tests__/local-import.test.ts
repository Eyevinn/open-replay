import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalUploads } from '../lib/local-upload.js';
import { IMPORT_DIR } from '../lib/media-import.js';
import { StromClient } from '../lib/strom.js';
import { StromEvents } from '../lib/strom-events.js';
import type { TamsClient } from '../lib/tams.js';
import { localFileRoutes } from '../routes/media-import.js';
import { buildServer } from '../server.js';
import type { Services } from '../services.js';
import { fakeDb, type FakeDb } from './fake-db.js';
import { FakeTams } from './fake-tams.js';
import { MockStrom } from './mock-strom.js';

// Importing a file from the operator's own disk (#240): upload in parts, Strom downloads it once, the job runs as for an S3 file.
const PART = 10;
const FILE = randomBytes(25); // three parts: 10, 10, 5
const SERVICE_TOKEN = 'service-token-for-the-test';
const PRINT = 'match.mp4|25|1700000000000';

const until = async (check: () => Promise<boolean> | boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

let mock: MockStrom;
let tams: FakeTams;
let db: FakeDb;
let dir: string;
let services: Services;
let app: Awaited<ReturnType<typeof buildServer>>;
let free = 10 ** 12;
const api = (p: string) => `/api/v1${p}`;
const json = async (method: 'POST' | 'GET', path: string, payload?: object) => app.inject({ method, url: api(path), ...(payload ? { payload } : {}) });
const create = (over: Record<string, unknown> = {}) => json('POST', '/local-uploads', { fileName: 'match.mp4', size: FILE.length, fingerprint: PRINT, ...over });
const part = (id: string, n: number, body = FILE.subarray(n * PART, (n + 1) * PART)) =>
  app.inject({ method: 'PUT', url: api(`/local-uploads/${id}/parts/${n}`), headers: { 'content-type': 'application/octet-stream' }, payload: body });
const jobOf = async (id: string) => (await app.inject(api(`/imports/${id}`))).json() as Record<string, any>;
const settled = (id: string) => until(async () => ['finished', 'failed'].includes((await jobOf(id)).state));
const clipsOf = async () => (await app.inject(api('/clips?groupId=g1'))).json() as Record<string, any>[];
const uploadsLeft = async () => (await readdir(dir)).length;

/** A complete upload, and the import started from it. */
async function uploaded(): Promise<string> {
  const id = (await create()).json().uploadId as string;
  for (let n = 0; n < 3; n++) expect((await part(id, n)).statusCode).toBe(200);
  return id;
}
const startLocal = (uploadId: string) => json('POST', '/groups/g1/imports/local', { uploadId });

async function finishRun(streamId = 'imp-1') {
  await until(() => mock.requests.some((r) => /^POST \/api\/flows\/flow-\d+\/start$/.test(r)));
  const out = mock.createdFlows.at(-1)!['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output');
  tams.write(streamId, out.properties.tags);
  await until(() => mock.eventSockets.size > 0);
  mock.sendTamsWriteFinished(`flow-${mock.createdFlows.length}`);
}

beforeEach(async () => {
  free = 10 ** 12;
  dir = await mkdtemp(join(tmpdir(), 'or-local-'));
  tams = new FakeTams();
  db = fakeDb();
  db.seed({ _id: 'g1', type: 'replay-set', name: 'Cup final', gateway: 'gw.test', selector: { kind: 'endpoints', flowIds: ['cam-1', 'cam-2'] }, cameras: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  mock = new MockStrom({ timeScale: 0.02, mediaPlayerProperties: ['mode', 'playlist', 'eos_at_end'], tamsOutputProperties: ['offline'] });
  mock.addGroup('f1', 'studio-g1');
  mock.addGroup('f1', 'studio-g1-a');
  const strom = new StromClient({ url: await mock.listen(), key: undefined });
  services = {
    strom, stromEvents: new StromEvents(strom, 50), tams: tams as unknown as TamsClient, encoderPreference: 'software',
    importTiming: { pollMs: 10, stallMs: 400, runMs: 4000 }, startTiming: { timeoutMs: 2000, pollMs: 10 },
    localUploads: { dir, partBytes: PART, freeBytes: async () => free }, serviceToken: async () => SERVICE_TOKEN,
  };
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, services);
  // Strom fetches the file from this app, so it listens; the address is read when an import starts.
  services.publicUrl = await app.listen({ port: 0, host: '127.0.0.1' });
});
afterEach(async () => {
  await app.close();
  await mock.close();
  await rm(dir, { recursive: true, force: true });
});

describe('upload in parts', () => {
  it('assembles the parts byte for byte, answering how far it has come', async () => {
    const res = await create();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ fileName: 'match.mp4', size: 25, partBytes: PART, totalParts: 3, parts: 0, complete: false });
    const id = res.json().uploadId as string;
    expect((await part(id, 0)).json()).toMatchObject({ parts: 1, complete: false });
    expect((await part(id, 1)).json()).toMatchObject({ parts: 2, complete: false });
    expect((await part(id, 2)).json()).toMatchObject({ parts: 3, complete: true });
    expect(Buffer.compare(await readFile(join(dir, id, 'data')), FILE)).toBe(0);
  });

  it('continues an interrupted upload from its last part: the same fingerprint finds it again, also after a restart', async () => {
    const id = (await create()).json().uploadId as string;
    await part(id, 0);
    await part(id, 1);
    const again = (await create()).json();
    expect(again).toMatchObject({ uploadId: id, parts: 2, complete: false });
    // A restart: a new app on the same folder reads the parts from disk.
    await app.close();
    app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, services);
    services.publicUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    expect((await create()).json()).toMatchObject({ uploadId: id, parts: 2 });
    expect((await part(id, 2)).json().complete).toBe(true);
    expect(Buffer.compare(await readFile(join(dir, id, 'data')), FILE)).toBe(0);
    // Another file is another upload.
    expect((await create({ fingerprint: 'other|25|1' })).json().uploadId).not.toBe(id);
  });

  it('refuses parts out of order, of the wrong size or past the end, and a part that is sent again is harmless', async () => {
    const id = (await create()).json().uploadId as string;
    expect((await part(id, 1)).statusCode).toBe(409);
    expect((await part(id, 0, FILE.subarray(0, 9))).statusCode).toBe(422);
    expect((await part(id, 3)).statusCode).toBe(422);
    expect((await part(id, 0)).statusCode).toBe(200);
    expect((await part(id, 0)).json()).toMatchObject({ parts: 1 });
    expect((await part('00000000-0000-0000-0000-000000000000', 0)).statusCode).toBe(404);
    expect((await part('../../etc', 0)).statusCode).toBe(404);
  });

  it('takes a part above the default body limit of about 1 MiB (the parts route only)', async () => {
    await app.close();
    const big = randomBytes(3 * 1024 * 1024);
    services.localUploads = { dir, partBytes: 2 * 1024 * 1024, freeBytes: async () => free };
    app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, services);
    services.publicUrl = 'http://127.0.0.1:1';
    const id = (await create({ size: big.length, fingerprint: 'big' })).json().uploadId as string;
    expect((await part(id, 0, big.subarray(0, 2 * 1024 * 1024))).statusCode).toBe(200);
    expect((await part(id, 1, big.subarray(2 * 1024 * 1024))).json().complete).toBe(true);
    // Any other route keeps the default: a JSON body above it is refused.
    const res = await app.inject({ method: 'POST', url: api('/local-uploads'), payload: { fileName: 'x'.repeat(2 * 1024 * 1024), size: 1, fingerprint: 'a' } });
    expect(res.statusCode).toBe(413);
  });

  it('removes an upload nobody touched for a day, with its file, but not one an import has taken', async () => {
    let now = 1_000_000;
    const uploads = new LocalUploads({ dir, partBytes: PART, staleMs: 1000, now: () => now, freeBytes: async () => free });
    const a = await uploads.create({ fileName: 'a.mp4', size: 25, fingerprint: 'a' }, undefined);
    const b = await uploads.create({ fileName: 'b.mp4', size: 25, fingerprint: 'b' }, undefined);
    uploads.claim(b.uploadId);
    await uploads.putPart(a.uploadId, 0, FILE.subarray(0, 10));
    now += 500;
    expect(await uploads.sweep()).toBe(0);
    now += 600;
    expect(await uploads.sweep()).toBe(1);
    expect(existsSync(join(dir, a.uploadId))).toBe(false);
    expect(existsSync(join(dir, b.uploadId))).toBe(true);
    expect(await uploads.get(a.uploadId)).toBeUndefined();
    // A new upload sweeps first, so an abandoned one is gone without the timer.
    const d = await uploads.create({ fileName: 'd.mp4', size: 25, fingerprint: 'd' }, undefined);
    now += 5000;
    await uploads.create({ fileName: 'c.mp4', size: 25, fingerprint: 'c' }, undefined);
    expect(existsSync(join(dir, d.uploadId))).toBe(false);
    expect(await uploadsLeft()).toBe(2);
  });
});

describe('refused before any part is sent', () => {
  it('a file above the limit Strom reports is refused with the limit in the message', async () => {
    mock.downloadMaxBytes = 20;
    const res = await create();
    expect(res.statusCode).toBe(413);
    expect(res.json().error).toContain('20 bytes');
    expect(res.json().error).toContain('Strom accepts for a download');
    expect(await uploadsLeft()).toBe(0);
    mock.downloadMaxBytes = 25;
    expect((await create()).statusCode).toBe(200);
  });

  it('a file that does not fit on the disk is refused with a readable message, and nothing is written', async () => {
    free = 25 + PART; // less than the file plus two parts of room
    const res = await create();
    expect(res.statusCode).toBe(507);
    expect(res.json().error).toMatch(/not enough free disk space.*needs .*is free/);
    expect(await uploadsLeft()).toBe(0);
  });

  it('answers 503 naming PUBLIC_URL while the address is not set', async () => {
    delete services.publicUrl;
    for (const res of [await create(), await part('x', 0), await startLocal('x')]) {
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toContain('PUBLIC_URL');
    }
  });

  it('refuses to import an upload that is not finished, or one that is not there', async () => {
    const id = (await create()).json().uploadId as string;
    await part(id, 0);
    const half = await startLocal(id);
    expect(half.statusCode).toBe(409);
    expect(half.json().error).toContain('1 of 3 parts');
    expect((await startLocal('00000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
  });
});

describe('the import', () => {
  it('has Strom download from a one-time address with the service token, imports the file, and deletes both copies', async () => {
    const id = await uploaded();
    const started = await startLocal(id);
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ groupId: 'g1', connectionId: 'local', fileName: 'match.mp4', totalBytes: 25 });
    const jobId = started.json().jobId as string;
    await finishRun();
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job).toMatchObject({ state: 'finished', clipId: expect.any(String), streamId: 'imp-1' });

    // The request to Strom: a one-time address of this service, and the Authorization header as a list.
    expect(mock.downloadRequests).toHaveLength(1);
    const dl = mock.downloadRequests[0]!;
    expect(dl['url']).toMatch(new RegExp(`^${services.publicUrl}/api/v1/local-files/[A-Za-z0-9_-]{43}$`));
    expect(dl['headers']).toEqual([{ name: 'Authorization', value: `Bearer ${SERVICE_TOKEN}` }]);
    expect(dl['path']).toBe(`${IMPORT_DIR}/${jobId}`);
    expect(job.bytes).toBe(25);
    expect(JSON.stringify(job)).not.toContain(dl['url'].split('/').pop());
    const clips = await clipsOf();
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ name: 'match.mp4', imported: true });

    // Strom's copy and Open Replay's copy are gone, and the address does not work any more.
    expect([...mock.media.keys()]).toEqual([]);
    expect(await uploadsLeft()).toBe(0);
    expect((await app.inject(dl['url'].replace(services.publicUrl!, ''))).statusCode).toBe(404);
  });

  it('a download address that Strom was sent to a sign-in page for ends failed: token not used, no clip, both copies gone', async () => {
    mock.proxySignInPage = true;
    const jobId = (await startLocal(await uploaded())).json().jobId as string;
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job.state).toBe('failed');
    expect(job.error).toMatch(/did not fetch the file from Open Replay.*refused or had expired/);
    expect(mock.createdFlows).toHaveLength(0);
    expect(await clipsOf()).toEqual([]);
    expect([...mock.media.keys()]).toEqual([]);
    expect(mock.mediaDirs.has(`${IMPORT_DIR}/${jobId}`)).toBe(false);
    expect(await uploadsLeft()).toBe(0);
  });

  it('a done download whose byte count is not the uploaded size ends failed, with no clip', async () => {
    mock.reportBytes = 7;
    const jobId = (await startLocal(await uploaded())).json().jobId as string;
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job.state).toBe('failed');
    expect(job.error).toBe('Strom downloaded 7 bytes but the uploaded file is 25 bytes. Try again.');
    expect(mock.createdFlows).toHaveLength(0);
    expect(await clipsOf()).toEqual([]);
    expect([...mock.media.keys()]).toEqual([]);
    expect(await uploadsLeft()).toBe(0);
  });

  it('a download Strom refuses ends failed and deletes the upload; so does a cancel of a waiting job', async () => {
    mock.refuseDownload = { status: 413, error: 'above the limit' };
    const first = (await startLocal(await uploaded())).json().jobId as string;
    await settled(first);
    expect((await jobOf(first)).error).toContain('Strom would not download the file (413)');
    expect(await uploadsLeft()).toBe(0);

    mock.refuseDownload = undefined;
    mock.downloadDelayMs = 60_000;
    const running = (await startLocal(await uploaded())).json().jobId as string;
    await until(() => mock.downloadRequests.length === 2);
    const waiting = (await startLocal((await create({ fingerprint: 'second' }).then(async (r) => { const i = r.json().uploadId as string; for (let n = 0; n < 3; n++) await part(i, n); return r; })).json().uploadId)).json().jobId as string;
    expect(await uploadsLeft()).toBe(2);
    expect((await json('POST', `/imports/${waiting}/cancel`)).statusCode).toBe(200);
    expect(await uploadsLeft()).toBe(1);
    expect((await json('POST', `/imports/${running}/cancel`)).statusCode).toBe(200);
    expect(await uploadsLeft()).toBe(0);
  });
});

describe('the one-time address', () => {
  const fresh = async (opts: { tokenMs?: number; now?: () => number } = {}) => {
    const uploads = new LocalUploads({ dir, partBytes: PART, freeBytes: async () => free, ...opts });
    const up = await uploads.create({ fileName: 'a.mp4', size: 25, fingerprint: 'a' }, undefined);
    for (let n = 0; n < 3; n++) await uploads.putPart(up.uploadId, n, FILE.subarray(n * PART, (n + 1) * PART));
    return { uploads, id: up.uploadId };
  };

  it('serves the file once, byte for byte, then refuses (410)', async () => {
    const { uploads, id } = await fresh();
    const token = uploads.oneTimeToken(id);
    const bare = Fastify();
    await bare.register(localFileRoutes, { uploads, prefix: '/api/v1' });
    const first = await bare.inject(`/api/v1/local-files/${token}`);
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('application/octet-stream');
    expect(Buffer.compare(first.rawPayload, FILE)).toBe(0);
    expect(uploads.wasServed(token)).toBe(true);
    expect((await bare.inject(`/api/v1/local-files/${token}`)).statusCode).toBe(410);
    expect((await bare.inject('/api/v1/local-files/not-a-token')).statusCode).toBe(404);
  });

  it('gives the file to exactly one of two parallel requests (200 and 410)', async () => {
    const { uploads, id } = await fresh();
    const token = uploads.oneTimeToken(id);
    const bare = Fastify();
    await bare.register(localFileRoutes, { uploads, prefix: '/api/v1' });
    const res = await Promise.all([bare.inject(`/api/v1/local-files/${token}`), bare.inject(`/api/v1/local-files/${token}`)]);
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 410]);
  });

  it('retires the token when the file is gone', async () => {
    const { uploads, id } = await fresh();
    const token = uploads.oneTimeToken(id);
    await uploads.remove(id);
    await expect(uploads.serve(token)).rejects.toMatchObject({ status: 404 });
    await expect(uploads.serve(token)).rejects.toMatchObject({ status: 404 });
  });

  it('expires after its short life, unused', async () => {
    let now = 1000;
    const { uploads, id } = await fresh({ tokenMs: 60_000, now: () => now });
    const token = uploads.oneTimeToken(id);
    now += 60_001;
    await expect(uploads.serve(token)).rejects.toMatchObject({ status: 410, message: 'This address has expired.' });
    expect(uploads.wasServed(token)).toBe(false);
  });

  it('is outside the shared key check, while the upload routes stay inside it', async () => {
    await app.close();
    app = await buildServer({ apiKey: 'k3y', corsOrigin: undefined, logLevel: 'silent' }, db, services);
    expect((await app.inject({ method: 'POST', url: api('/local-uploads'), payload: { fileName: 'a', size: 1, fingerprint: 'a' } })).statusCode).toBe(401);
    expect((await app.inject(api('/local-files/abc'))).statusCode).toBe(404);
  });
});
