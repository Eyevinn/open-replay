import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { S3_PART_SIZE } from '../lib/s3.js';
import { StromClient } from '../lib/strom.js';
import { StromEvents } from '../lib/strom-events.js';
import type { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { fakeDb, type FakeDb } from './fake-db.js';
import { FakeS3 } from './fake-s3.js';
import { MockStrom, type MockOptions } from './mock-strom.js';

// Exporting to an S3 bucket (#232): the multipart upload to a fake S3 on 127.0.0.1, with MockStrom for Strom.
const SECRET = 'S3cr3t-Key-0123456789';
const T0 = 1_800_000_000;
const sec = (s: number) => (BigInt(s) * 1_000_000_000n).toString();
const PART = 1024;
/** 2.5 parts of the test part size. */
const BYTES = Buffer.from(Array.from({ length: PART * 2 + 512 }, (_, i) => i % 251));

const until = async (check: () => Promise<boolean> | boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

let mock: MockStrom;
let s3: FakeS3;
let db: FakeDb;
let app: Awaited<ReturnType<typeof buildServer>>;
const exp = (p: string) => `/api/v1${p}`;
const post = async (path: string, payload?: object) => app.inject({ method: 'POST', url: exp(path), ...(payload ? { payload } : {}) });
const jobState = async (id: string) => (await app.inject(exp(`/exports/${id}`))).json() as Record<string, any>;
const settled = (id: string) => until(async () => ['finished', 'failed'].includes((await jobState(id)).state));
const mediaKeys = () => [...mock.media.keys()];

/** A mock Strom and the API on it. */
async function start(extra: MockOptions = {}) {
  mock = new MockStrom({ timeScale: 0.02, recordedBytes: BYTES, ...extra });
  mock.addGroup('f1', 'studio-g1');
  mock.addGroup('f1', 'studio-g1-a');
  const strom = new StromClient({ url: await mock.listen(), key: undefined });
  db = fakeDb();
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent', trustedStorageHosts: ['127.0.0.1'] }, db, {
    strom, stromEvents: new StromEvents(strom, 50), exportPartSize: PART,
    tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient,
  });
}

beforeEach(async () => {
  s3 = new FakeS3({ AKIATEST: SECRET }, ['replays']);
  await s3.start();
  await start();
});
afterEach(async () => {
  await app.close();
  await mock.close();
  await s3.stop();
});

async function connection(over: Record<string, unknown> = {}): Promise<string> {
  const res = await post('/storage-connections', { name: `Archive ${Math.random()}`, endpoint: s3.endpoint, useSsl: false, region: 'us-east-1', accessKey: 'AKIATEST', secretKey: SECRET, bucket: 'replays', prefix: 'exports', ...over });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

async function library(name = 'Highlights') {
  const clip = async (n: string, streamId: string, from: number, len: number) => (await post('/clips', { groupId: 'g1', name: n, streamId, inT: sec(T0 + from), outT: sec(T0 + from + len) })).json().id as string;
  const a = await clip('Goal', 'cam-1', 0, 4);
  const b = await clip('B', 'cam-2', 10, 6);
  const playlist = (await post('/playlists', { groupId: 'g1', name, autoPlay: true, items: [{ clipId: a }, { clipId: b }] })).json().id as string;
  return { clip: a, playlist };
}

const exportPlaylist = async (playlist: string, destination?: string) => post(`/playlists/${encodeURIComponent(playlist)}/export`, destination ? { destination } : undefined);

describe('the destination of an export (#232)', () => {
  it('is local disk when the request has no destination, and the file is downloaded as before', async () => {
    const { playlist } = await library();
    const started = await exportPlaylist(playlist);
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ destination: 'local' });
    await settled(started.json().jobId);
    expect(await jobState(started.json().jobId)).toMatchObject({ state: 'finished', destination: 'local' });
    expect((await app.inject(exp(`/exports/${started.json().jobId}/file`))).statusCode).toBe(200);
    expect(s3.requests).toEqual([]);
    // `local` named out loud is the same.
    const named = await exportPlaylist(playlist, 'local');
    expect(named.json()).toMatchObject({ destination: 'local' });
  });

  it('refuses a storage connection that does not exist', async () => {
    const { playlist } = await library();
    const res = await exportPlaylist(playlist, 'storageconn-nope');
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe('No such storage connection.');
    expect(mock.createdFlows).toHaveLength(0);
  });

  it('uploads at most 16 MiB at a time by default', () => {
    expect(S3_PART_SIZE).toBe(16 * 1024 * 1024);
  });
});

describe('exporting to a bucket (#232)', () => {
  it('uploads a playlist in parts, deletes the file from Strom and reports the connection, bucket and key', async () => {
    const id = await connection({ name: 'Archive MinIO' });
    const { playlist } = await library();
    const started = await exportPlaylist(playlist, id);
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ destination: id, state: 'starting' });
    const jobId = started.json().jobId as string;
    await settled(jobId);
    const job = await jobState(jobId);
    expect(job).toMatchObject({ state: 'finished', destination: id, connectionName: 'Archive MinIO', bucket: 'replays' });
    expect(job.key).toMatch(/^exports\/Highlights-[0-9a-f]{8}\.mp4$/);
    // The whole file, in order, in parts of at most the part size: 1024, 1024, 512.
    expect(s3.objects.get(`replays/${job.key}`)?.equals(BYTES)).toBe(true);
    expect(s3.partSizes).toEqual([PART, PART, 512]);
    const calls = s3.requests.map((r) => r.replace(/uploadId=[^&]+/, 'uploadId=X'));
    expect(calls[0]).toMatch(/^POST \/replays\/exports\/Highlights-[0-9a-f]{8}\.mp4\?uploads=$/);
    expect(calls.filter((c) => c.includes('partNumber='))).toHaveLength(3);
    expect(calls.at(-1)).toMatch(/^POST .*\?uploadId=X$/);
    expect(s3.uploads.size).toBe(0);
    // The file and its folder are gone from Strom; there is nothing to download.
    expect(mediaKeys()).toEqual([]);
    expect(mock.requests).toContain(`DELETE /api/media/directory/open-replay-exports/${jobId}`);
    expect((await app.inject(exp(`/exports/${jobId}/file`))).statusCode).toBe(409);
    // The secret key is in no reply.
    expect(JSON.stringify(job)).not.toContain(SECRET);
  });

  it('uploads a clip', async () => {
    const id = await connection();
    const { clip } = await library();
    const started = await post(`/clips/${encodeURIComponent(clip)}/export`, { destination: id });
    expect(started.statusCode).toBe(202);
    await settled(started.json().jobId);
    const job = await jobState(started.json().jobId);
    expect(job).toMatchObject({ state: 'finished', kind: 'clip' });
    expect(job.key).toMatch(/^exports\/Goal-[0-9a-f]{8}\.mp4$/);
    expect(s3.objects.has(`replays/${job.key}`)).toBe(true);
  });

  it('never overwrites: a second export of the same name gets its own key', async () => {
    const id = await connection();
    const { playlist } = await library();
    const first = (await exportPlaylist(playlist, id)).json().jobId as string;
    const second = (await exportPlaylist(playlist, id)).json().jobId as string;
    await settled(first);
    await settled(second);
    const keys = [(await jobState(first)).key, (await jobState(second)).key];
    expect(keys[0]).not.toBe(keys[1]);
    expect([...s3.objects.keys()].sort()).toEqual(keys.map((k) => `replays/${k}`).sort());
  });

  it('keeps a bucket with no prefix at its root', async () => {
    const id = await connection({ prefix: '' });
    const { playlist } = await library();
    const jobId = (await exportPlaylist(playlist, id)).json().jobId as string;
    await settled(jobId);
    expect((await jobState(jobId)).key).toMatch(/^Highlights-[0-9a-f]{8}\.mp4$/);
  });

  it('aborts the multipart upload when a part fails, and says so', async () => {
    const id = await connection();
    const { playlist } = await library();
    s3.failPart = 2;
    const jobId = (await exportPlaylist(playlist, id)).json().jobId as string;
    await settled(jobId);
    const job = await jobState(jobId);
    expect(job).toMatchObject({ state: 'failed', retryable: true });
    expect(job.error).toContain('InternalError');
    expect(s3.requests.some((r) => r.startsWith('DELETE ') && r.includes('uploadId='))).toBe(true);
    expect(s3.uploads.size).toBe(0);
    expect(s3.objects.size).toBe(0);
    // The file is kept for a retry.
    expect(mediaKeys()).toHaveLength(1);
  });

  it('ends failed with a readable message on a 403, keeps the file, and a retry after the key is fixed uploads without rendering again', async () => {
    const id = await connection({ secretKey: 'not-the-secret' });
    const { playlist } = await library();
    const jobId = (await exportPlaylist(playlist, id)).json().jobId as string;
    await settled(jobId);
    const failed = await jobState(jobId);
    expect(failed).toMatchObject({ state: 'failed', retryable: true });
    expect(failed.error).toContain('secret key was not accepted');
    expect(failed.error).not.toContain('not-the-secret');
    expect(mediaKeys()).toHaveLength(1);
    expect(s3.objects.size).toBe(0);
    const flowsBefore = mock.createdFlows.length;

    // The secret key is fixed on the connection, then the upload is retried.
    expect((await app.inject({ method: 'PATCH', url: exp(`/storage-connections/${id}`), payload: { secretKey: SECRET } })).statusCode).toBe(200);
    const retried = await post(`/exports/${jobId}/retry`);
    expect(retried.statusCode).toBe(202);
    expect(retried.json()).toMatchObject({ state: 'uploading' });
    await settled(jobId);
    const job = await jobState(jobId);
    expect(job).toMatchObject({ state: 'finished' });
    expect(job.error).toBeUndefined();
    expect(s3.objects.get(`replays/${job.key}`)?.equals(BYTES)).toBe(true);
    // No second render, and the file is gone from Strom.
    expect(mock.createdFlows).toHaveLength(flowsBefore);
    expect(mediaKeys()).toEqual([]);
  });

  it('fails readably when the connection was deleted, and retry is refused for a local or a finished job', async () => {
    const id = await connection();
    const { playlist } = await library();
    const jobId = (await exportPlaylist(playlist, id)).json().jobId as string;
    expect((await app.inject({ method: 'DELETE', url: exp(`/storage-connections/${id}`) })).statusCode).toBe(204);
    await settled(jobId);
    expect((await jobState(jobId)).error).toBe('The storage connection no longer exists.');
    const local = (await exportPlaylist(playlist)).json().jobId as string;
    await settled(local);
    expect((await post(`/exports/${local}/retry`)).statusCode).toBe(409);
    expect((await post('/exports/nope/retry')).statusCode).toBe(404);
  });

  it('removes the kept file when a failed upload is cleared', async () => {
    const id = await connection({ secretKey: 'wrong' });
    const { playlist } = await library();
    const jobId = (await exportPlaylist(playlist, id)).json().jobId as string;
    await settled(jobId);
    expect(mediaKeys()).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: exp(`/exports/${jobId}`) })).statusCode).toBe(204);
    expect(mediaKeys()).toEqual([]);
  });
});

describe('a compact MP4 to a bucket (#247)', () => {
  it.each([
    ['lists', ['container', 'compact_mp4'], true],
    ['does not list', ['container'], false],
  ])('when the Recorder %s compact_mp4', async (_name, recorderProperties, set) => {
    // The offline path needs a mock of its own: the block definitions are fixed when a mock is made.
    await app.close();
    await mock.close();
    await start({ mediaPlayerProperties: ['mode', 'source', 'clips'], recorderProperties });
    const id = await connection();
    const { playlist } = await library();
    const jobId = (await exportPlaylist(playlist, id)).json().jobId as string;
    await until(() => mock.requests.includes('POST /api/flows/flow-1/start') && mock.eventSockets.size > 0);
    mock.sendPipelineEos('flow-1');
    await settled(jobId);
    expect(await jobState(jobId)).toMatchObject({ state: 'finished', path: 'offline' });
    const recorder = (mock.createdFlows[0]!['blocks'] as { block_definition_id: string; properties: Record<string, unknown> }[]).find((b) => b.block_definition_id === 'builtin.recorder')!.properties;
    expect(recorder).toStrictEqual({ container: 'mp4', num_video_tracks: 1, num_audio_tracks: 1, output_dir: `open-replay-exports/${jobId}`, filename_prefix: 'export', max_size_time_secs: 0, max_size_mb: 0, max_duration_mins: 0, ...(set ? { compact_mp4: true } : {}) });
  });
});
