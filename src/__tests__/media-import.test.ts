import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReplayHub } from '../lib/replay-hub.js';
import { IMPORTED_TAG, IMPORTED_TAG_VALUE, isImported } from '../lib/imported.js';
import { IMPORT_DIR, IMPORT_JOB_TAG, IMPORT_START_BEFORE_MS, MediaImports } from '../lib/media-import.js';
import { exportVideoEncProperties } from '../lib/playlist-export.js';
import { MAX_PRESIGN_SECONDS, presignGetUrl } from '../lib/s3.js';
import { StromClient } from '../lib/strom.js';
import { StromEvents } from '../lib/strom-events.js';
import { TamsHttpError, type TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { FakeTams, T0 } from './fake-tams.js';
import { fakeDb, type FakeDb } from './fake-db.js';
import { FakeS3 } from './fake-s3.js';
import { MockStrom } from './mock-strom.js';

// Importing a file from an S3 connection as a clip (#238), against MockStrom, a fake S3 and a fake TAMS store.
const SECRET = 'S3cr3t-Key-0123456789';
const sec = (s: number) => (BigInt(s) * 1_000_000_000n).toString();
const MP4 = Buffer.from('FAKE-MP4-BYTES-0123456789');

const until = async (check: () => Promise<boolean> | boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

/** The media player of a Strom that can end its stream at the end of a playlist. */
const PLAYER = ['mode', 'playlist', 'eos_at_end'];

let mock: MockStrom;
let s3: FakeS3;
let db: FakeDb;
let tams: FakeTams;
let app: Awaited<ReturnType<typeof buildServer>>;
const api = (p: string) => `/api/v1${p}`;
const post = async (path: string, payload?: object) => app.inject({ method: 'POST', url: api(path), ...(payload ? { payload } : {}) });
const jobOf = async (id: string) => (await app.inject(api(`/imports/${id}`))).json() as Record<string, any>;
const settled = (id: string) => until(async () => ['finished', 'failed'].includes((await jobOf(id)).state));
const clipsOf = async () => (await app.inject(api('/clips?groupId=g1'))).json() as Record<string, any>[];
const importOf = (key: string, connectionId: string) => post('/groups/g1/imports', { connectionId, key });

async function boot(opts: { mock?: ConstructorParameters<typeof MockStrom>[0]; keepDb?: boolean } = {}) {
  mock = new MockStrom({ timeScale: 0.02, mediaPlayerProperties: PLAYER, tamsOutputProperties: ['offline'], ...opts.mock });
  mock.addGroup('f1', 'studio-g1');
  mock.addGroup('f1', 'studio-g1-a');
  const strom = new StromClient({ url: await mock.listen(), key: undefined });
  db ??= fakeDb();
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent', trustedStorageHosts: ['127.0.0.1'] }, db, {
    strom, stromEvents: new StromEvents(strom, 50), tams: tams as unknown as TamsClient, encoderPreference: 'software',
    importTiming: { pollMs: 10, stallMs: 400, runMs: 4000 }, startTiming: { timeoutMs: 2000, pollMs: 10 },
  });
}

beforeEach(async () => {
  s3 = new FakeS3({ AKIATEST: SECRET }, ['replays']);
  await s3.start();
  s3.objects.set('replays/imports/match.mp4', MP4);
  s3.objects.set('replays/imports/more/goal one.mov', Buffer.from('MOV'));
  s3.objects.set('replays/other/elsewhere.mp4', Buffer.from('X'));
  tams = new FakeTams();
  db = fakeDb();
  db.seed({ _id: 'g1', type: 'replay-set', name: 'Cup final', gateway: 'gw.test', selector: { kind: 'endpoints', flowIds: ['cam-1', 'cam-2'] }, cameras: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  await boot();
});
afterEach(async () => {
  await app.close();
  await mock.close();
  await s3.stop();
});

async function connection(over: Record<string, unknown> = {}): Promise<string> {
  const res = await post('/storage-connections', { name: `Archive ${Math.random()}`, endpoint: s3.endpoint, useSsl: false, region: 'us-east-1', accessKey: 'AKIATEST', secretKey: SECRET, bucket: 'replays', prefix: 'imports', ...over });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

/** Plays Strom's side of a running import: the flow started, the TAMS Output wrote a stream, the player reached its end, the write ended. */
async function finishRun(streamId = 'imp-1', outcome: 'complete' | 'error' = 'complete') {
  await until(() => mock.requests.some((r) => /^POST \/api\/flows\/flow-\d+\/start$/.test(r)));
  const flow = mock.createdFlows.at(-1)!;
  const out = flow['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output');
  tams.write(streamId, out.properties.tags);
  await until(() => mock.eventSockets.size > 0);
  const flowId = `flow-${mock.createdFlows.length}`;
  if (outcome === 'complete') {
    mock.sendPipelineEos(flowId);
    mock.sendTamsWriteFinished(flowId);
  } else mock.sendEvent({ type: 'PipelineError', data: { flow_id: flowId, error: 'no decoder for application/pdf' } });
}

describe('listing the objects of a connection', () => {
  it('lists the keys under the connection prefix, a page at a time, without the secret key', async () => {
    const id = await connection();
    const first = await app.inject(api(`/storage-connections/${id}/objects?max=1`));
    expect(first.statusCode).toBe(200);
    expect(first.json().prefix).toBe('imports/');
    expect(first.json().objects).toEqual([{ key: 'imports/match.mp4', size: MP4.length, lastModified: '2026-12-01T10:00:00.000Z' }]);
    expect(first.json().nextToken).toBeTruthy();
    const second = await app.inject(api(`/storage-connections/${id}/objects?max=1&token=${encodeURIComponent(first.json().nextToken)}`));
    expect(second.json().objects.map((o: any) => o.key)).toEqual(['imports/more/goal one.mov']);
    expect(second.json().nextToken).toBeUndefined();
    expect(JSON.stringify([first.json(), second.json()])).not.toContain(SECRET);
    expect(s3.requests.every((r) => r.startsWith('GET /replays?'))).toBe(true);
  });

  it('narrows to a folder inside the prefix, and refuses a folder that leaves it', async () => {
    const id = await connection();
    const sub = await app.inject(api(`/storage-connections/${id}/objects?folder=more`));
    expect(sub.json().objects.map((o: any) => o.key)).toEqual(['imports/more/goal one.mov']);
    expect((await app.inject(api(`/storage-connections/${id}/objects?folder=..%2Fother`))).statusCode).toBe(400);
  });

  it('is 404 for an unknown connection, and 502 with a readable reason when the store refuses', async () => {
    expect((await app.inject(api('/storage-connections/storageconn-nope/objects'))).statusCode).toBe(404);
    const wrong = await connection({ secretKey: 'not-the-secret-key' });
    const res = await app.inject(api(`/storage-connections/${wrong}/objects`));
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain('SignatureDoesNotMatch');
    const gone = await connection({ bucket: 'nobucket' });
    expect((await app.inject(api(`/storage-connections/${gone}/objects`))).json().error).toContain('NoSuchBucket');
  });
});

describe('the signed GET URL', () => {
  const target = { endpoint: '127.0.0.1:1', useSsl: false, region: 'us-east-1', accessKey: 'AKIATEST', secretKey: SECRET, bucket: 'replays' };
  it('reads the object with no other credential, and is the only thing that carries the signature', async () => {
    const t = { ...target, endpoint: s3.endpoint };
    const url = presignGetUrl(t, 'imports/match.mp4');
    expect(url).toMatch(/X-Amz-Signature=[0-9a-f]{64}$/);
    expect(url).not.toContain(SECRET);
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(MP4);
    expect(s3.presignedUsed).toEqual(['GET /replays/imports/match.mp4']);
  });
  it('is refused when it has expired, for another key, or with another secret', async () => {
    const t = { ...target, endpoint: s3.endpoint };
    expect((await fetch(presignGetUrl(t, 'imports/match.mp4', { now: new Date(Date.now() - 3600_000), expiresSec: 60 }))).status).toBe(403);
    expect((await fetch(presignGetUrl(t, 'imports/match.mp4').replace('match.mp4', 'other.mp4'))).status).toBe(403);
    expect((await fetch(presignGetUrl({ ...t, secretKey: 'wrong' }, 'imports/match.mp4'))).status).toBe(403);
  });
  it('is short-lived: 15 minutes by default in an import, and never more than an hour', () => {
    expect(presignGetUrl(target, 'a', { expiresSec: 999_999 })).toContain(`X-Amz-Expires=${MAX_PRESIGN_SECONDS}`);
    expect(presignGetUrl(target, 'a')).toContain('X-Amz-Expires=900');
  });
  it('encodes a key with spaces and special characters', () => {
    const url = presignGetUrl(target, 'imports/goal one (1).mov');
    expect(url).toContain('/replays/imports/goal%20one%20%281%29.mov?');
  });
});

describe('an import that works', () => {
  it('has Strom download the file, builds the import flow, and makes one imported clip that covers the stream', async () => {
    const id = await connection({ name: 'Archive MinIO' });
    const started = await importOf('imports/match.mp4', id);
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ groupId: 'g1', connectionId: id, key: 'imports/match.mp4', fileName: 'match.mp4' });
    const jobId = started.json().jobId as string;
    await finishRun('imp-1');
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job).toMatchObject({ state: 'finished', progress: 1, connectionName: 'Archive MinIO', streamId: 'imp-1', bytes: MP4.length, totalBytes: MP4.length });
    expect(job.error).toBeUndefined();

    // Strom was handed a signed URL for the key, into the job's folder.
    expect(mock.downloadRequests).toHaveLength(1);
    const dl = mock.downloadRequests[0]!;
    expect(dl['url']).toMatch(new RegExp(`^http://${s3.endpoint}/replays/imports/match\\.mp4\\?X-Amz-Algorithm=AWS4-HMAC-SHA256&.*X-Amz-Expires=900&.*X-Amz-Signature=[0-9a-f]{64}$`));
    expect(dl['path']).toBe(`${IMPORT_DIR}/${jobId}`);
    expect(s3.presignedUsed).toEqual(['GET /replays/imports/match.mp4']);

    // The flow: player on the file -> videoformat at the FIRST camera's size (cam-1 is 1280x720, cam-2 1920x1080) -> the export's encoder -> TAMS Output.
    expect(mock.createdFlows).toHaveLength(1);
    const blocks = Object.fromEntries(mock.createdFlows[0]!['blocks'].map((b: any) => [b.block_definition_id, b.properties]));
    expect(JSON.parse(blocks['builtin.media_player'].playlist)).toEqual([`${IMPORT_DIR}/${jobId}/source.mp4`]);
    expect(blocks['builtin.media_player']).toMatchObject({ mode: 'playlist', loop_playlist: false, eos_at_end: true, sync: false });
    expect(blocks['builtin.media_player']).not.toHaveProperty('output_framerate');
    expect(blocks['builtin.videoformat']).toEqual({ resolution: '1280x720' });
    expect(blocks['builtin.videoenc']).toEqual(exportVideoEncProperties('software'));
    expect(blocks['builtin.audioenc']).toEqual({ codec: 'aac' });
    const out = blocks['builtin.tams_output'];
    expect(out).toMatchObject({ gateway_url: 'https://gw.test', auth_mode: 'osc', osc_service_id: 'svc-tams', container: 'mpegts' });
    expect(out).not.toHaveProperty('sync');
    expect(out.offline).toBe(true);
    // The stored times start a day before the clock (TAI, 37 s ahead of UTC), so an import never ends ahead of it.
    const [s, ns] = (out.offline_start_tai as string).split(':').map(Number) as [number, number];
    expect(ns).toBeLessThan(1e9);
    expect(Math.abs(s - (Date.now() / 1000 + 37 - IMPORT_START_BEFORE_MS / 1000))).toBeLessThan(30);
    expect(out.tags).toContain(`${IMPORTED_TAG}=${IMPORTED_TAG_VALUE}`);
    expect(out.tags).toContain(`${IMPORT_JOB_TAG}=${jobId}`);
    expect(out).not.toHaveProperty('retention_s');
    expect(mock.createdFlows[0]!['blocks'].map((b: any) => b.block_definition_id)).toEqual(['builtin.media_player', 'builtin.videoformat', 'builtin.videoenc', 'builtin.audioenc', 'builtin.tams_output']);
    expect(mock.createdFlows[0]!['links']).toContainEqual({ from: 'imp_in:video_out', to: 'imp_fmt:video_in' });
    expect(mock.createdFlows[0]!['links']).toContainEqual({ from: 'imp_in:audio_out', to: 'imp_aenc:audio_in' });
    // The flow is taken down, and the file and its folder are gone from Strom's media folder.
    expect(mock.requests).toContain('DELETE /api/flows/flow-1');
    expect([...mock.media.keys()]).toEqual([]);
    expect(mock.mediaDirs.has(`${IMPORT_DIR}/${jobId}`)).toBe(false);

    // One clip, named after the file, covering the stream (100 s to 160 s), marked imported by the API.
    const clips = await clipsOf();
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ name: 'match.mp4', groupId: 'g1', streamId: 'imp-1', inT: sec(100), outT: sec(160), imported: true, number: 1, speed: 1 });
    expect(job.clipId).toBe(clips[0]!['id']);
    // The stream is not a camera: it carries the marker, so no camera list shows it.
    expect(isImported(tams.flows.get('imp-1')!)).toBe(true);
  });

  it.each([
    ['is missing, as on a fresh Strom', false],
    ['is already there', true],
  ])('reaches the download and finishes when the parent folder of the imports %s', async (_, exists) => {
    if (exists) mock.mediaDirs.add(IMPORT_DIR);
    expect(mock.mediaDirs.has(IMPORT_DIR)).toBe(exists);
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    // A job that fails never starts a flow, so wait for either before playing Strom's side.
    await until(async () => mock.createdFlows.length > 0 || (await jobOf(jobId)).state === 'failed');
    expect((await jobOf(jobId)).error).toBeUndefined();
    expect(mock.downloadRequests[0]!['path']).toBe(`${IMPORT_DIR}/${jobId}`);
    await finishRun('imp-1');
    await settled(jobId);
    expect((await jobOf(jobId)).state).toBe('finished');
    // Only the job's own folder is removed afterwards.
    expect([...mock.mediaDirs]).toEqual([IMPORT_DIR]);
  });

  it('lists the audio channels of the imported stream as for a camera recording', async () => {
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await finishRun('imp-1');
    await settled(jobId);
    // The segments are on the multi flow, none on its members.
    expect([...tams.segments.keys()].filter((k) => k.startsWith('imp-1'))).toEqual(['imp-1']);
    const saved = await post('/playlists', { groupId: 'g1', name: 'P', items: [{ clipId: (await jobOf(jobId)).clipId }] });
    expect(saved.statusCode).toBe(201);
    expect(saved.json().items[0].audioChannels).toEqual([0]);
  });

  it('reads the length from the member flows when the multi flow has no segments, over the whole file', async () => {
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(() => mock.requests.some((r) => /\/start$/.test(r)));
    tams.writeMp4('imp-mp4', mock.createdFlows.at(-1)!['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output').properties.tags);
    // The sound starts a second before the picture and ends a second before it: the clip covers both.
    tams.segments.set('imp-mp4-v', ['[100:0_105:0)', '[155:0_160:0)']);
    tams.segments.set('imp-mp4-a', ['[99:0_105:0)', '[155:0_159:0)']);
    expect(tams.segments.has('imp-mp4')).toBe(false);
    await until(() => mock.eventSockets.size > 0);
    mock.sendTamsWriteFinished('flow-1');
    await settled(jobId);
    expect(await jobOf(jobId)).toMatchObject({ state: 'finished', streamId: 'imp-mp4' });
    expect(await clipsOf()).toMatchObject([{ streamId: 'imp-mp4', inT: sec(99), outT: sec(160) }]);
  });

  it('tells the replay set about the clip it made (#276)', async () => {
    const told = vi.spyOn(ReplayHub.prototype, 'libraryChanged');
    try {
      const id = await connection();
      const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
      expect(told).not.toHaveBeenCalled();
      await finishRun('imp-1');
      await settled(jobId);
      expect(told.mock.calls[0]).toEqual(['g1', ['clips']]);
    } finally {
      told.mockRestore();
    }
  });

  it('does not let a request mark a clip as imported', async () => {
    const res = await post('/clips', { groupId: 'g1', name: 'Fake', streamId: 'cam-1', inT: sec(T0), outT: sec(T0 + 4), imported: true });
    expect(res.statusCode).toBe(201);
    expect(res.json().imported).toBeUndefined();
  });

  it('reads the progress of the download from Strom', async () => {
    mock.downloadDelayMs = 150;
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(async () => (await jobOf(jobId)).state === 'downloading' && mock.downloads.length === 1);
    expect((await jobOf(jobId)).progress).toBeLessThan(0.5);
    await until(async () => (await jobOf(jobId)).state === 'importing');
    expect((await jobOf(jobId)).progress).toBe(0.5);
    await finishRun();
    await settled(jobId);
    expect((await jobOf(jobId)).state).toBe('finished');
  });

  it('runs one import at a time: the second waits for the first', async () => {
    const id = await connection();
    const a = (await importOf('imports/match.mp4', id)).json().jobId as string;
    const b = (await importOf('imports/more/goal one.mov', id)).json();
    expect(b.state).toBe('waiting');
    await finishRun('imp-1');
    await settled(a);
    await until(async () => (await jobOf(b.jobId)).state === 'importing');
    await until(() => mock.createdFlows.length === 2);
    await until(() => mock.requests.filter((r) => /\/start$/.test(r)).length === 2);
    tams.write('imp-2', mock.createdFlows[1]!['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output').properties.tags);
    mock.sendTamsWriteFinished('flow-2');
    await settled(b.jobId);
    expect((await jobOf(b.jobId)).state).toBe('finished');
    expect((await clipsOf()).map((c) => c['name']).sort()).toEqual(['goal one.mov', 'match.mp4']);
    expect([...mock.media.keys()]).toEqual([]);
    // The list keeps both until they are dropped; a clip stays when its job is dropped.
    expect((await app.inject(api('/imports?groupId=g1'))).json()).toHaveLength(2);
    expect((await app.inject({ method: 'DELETE', url: api(`/imports/${a}`) })).statusCode).toBe(204);
    expect((await app.inject(api(`/imports/${a}`))).statusCode).toBe(404);
    expect(await clipsOf()).toHaveLength(2);
  });
});

describe('an import that fails', () => {
  const noTrace = async (jobId: string) => {
    expect([...mock.media.keys()]).toEqual([]);
    expect(mock.mediaDirs.has(`${IMPORT_DIR}/${jobId}`)).toBe(false);
    expect(await clipsOf()).toEqual([]);
  };

  it('a download the store refuses (no such key) ends failed with a readable error, no flow, no clip, nothing in Strom\'s media folder', async () => {
    const id = await connection();
    const jobId = (await importOf('imports/missing.mp4', id)).json().jobId as string;
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job.state).toBe('failed');
    expect(job.error).toMatch(/^The download failed: .*answered 404/);
    expect(mock.createdFlows).toHaveLength(0);
    await noTrace(jobId);
  });

  it('a download Strom refuses to start (a private address, a size limit) says why, and never shows the signed URL', async () => {
    mock.refuseDownload = { status: 403, error: 'the address is private; see X-Amz-Signature=abc123deadbeef' };
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job.state).toBe('failed');
    expect(job.error).toContain('Strom would not download the file (403)');
    expect(job.error).not.toContain('abc123deadbeef');
    expect(job.error).not.toMatch(/X-Amz-Signature=[0-9a-f]/);
    await noTrace(jobId);
  });

  it('a download that stalls is failed', async () => {
    mock.downloadDelayMs = 5000;
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await settled(jobId);
    expect((await jobOf(jobId)).error).toBe('The download stopped: no bytes arrived for too long.');
    await noTrace(jobId);
  });

  it('a flow that errors (a PDF renamed to .mp4) ends failed, deletes the partial stream and the flow, makes no clip', async () => {
    s3.objects.set('replays/imports/fake.mp4', Buffer.from('%PDF-1.7'));
    const id = await connection();
    const jobId = (await importOf('imports/fake.mp4', id)).json().jobId as string;
    await finishRun('imp-partial', 'error');
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job.state).toBe('failed');
    expect(job.error).toBe('Strom could not import the file: no decoder for application/pdf');
    expect(job.clipId).toBeUndefined();
    expect(tams.deleted.sort()).toEqual(['imp-partial', 'imp-partial-a', 'imp-partial-v']);
    expect(tams.flows.has('imp-partial')).toBe(false);
    expect(mock.requests).toContain('DELETE /api/flows/flow-1');
    await noTrace(jobId);
  });

  /** A running import whose stream is half in the store, before Strom says anything about the end. */
  async function running(streamId = 'imp-partial'): Promise<string> {
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(() => mock.requests.some((r) => /\/start$/.test(r)));
    tams.write(streamId, mock.createdFlows.at(-1)!['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output').properties.tags);
    await until(() => mock.eventSockets.size > 0);
    return jobId;
  }

  it('a write Strom reports as failed ends the job with its reason, deletes the partial stream and makes no clip', async () => {
    const jobId = await running();
    mock.sendPipelineEos('flow-1');
    mock.sendTamsWriteFinished('flow-1', 'failed', { reason: '2 of 12 segments could not be written' });
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job.state).toBe('failed');
    expect(job.error).toBe('Strom could not write the file to the store: 2 of 12 segments could not be written');
    expect(job.clipId).toBeUndefined();
    expect(tams.flows.has('imp-partial')).toBe(false);
    expect(mock.requests).toContain('DELETE /api/flows/flow-1');
    await noTrace(jobId);
  });

  it('an end of stream alone, or a report from another flow or block, does not end the import', async () => {
    const jobId = await running();
    mock.sendPipelineEos('flow-1');
    mock.sendTamsWriteFinished('flow-9');
    mock.sendTamsWriteFinished('flow-1', 'complete', { blockId: 'other' });
    await new Promise((r) => setTimeout(r, 100));
    expect((await jobOf(jobId)).state).toBe('importing');
    expect(await clipsOf()).toEqual([]);
    expect(mock.requests).not.toContain('POST /api/flows/flow-1/stop');
    mock.sendTamsWriteFinished('flow-1');
    await settled(jobId);
    expect((await jobOf(jobId)).state).toBe('finished');
    expect(await clipsOf()).toHaveLength(1);
  });

  it('a file whose stored times would end ahead of the clock is refused and leaves no stream', async () => {
    const jobId = await running('imp-long');
    const ahead = Math.floor(Date.now() / 1000) + 3600;
    tams.segments.set('imp-long', [`[${ahead}:0_${ahead + 5}:0)`, `[${ahead + 55}:0_${ahead + 60}:0)`]);
    mock.sendTamsWriteFinished('flow-1');
    await settled(jobId);
    expect((await jobOf(jobId)).error).toBe('The file is too long to import: it has to be shorter than 24 hours.');
    expect(tams.flows.has('imp-long')).toBe(false);
    await noTrace(jobId);
  });

  it('a flow Strom will not start ends failed with Strom\'s reason, and cleans up', async () => {
    await app.close();
    await mock.close();
    await boot({ mock: { failStart: { error: 'Failed to start flow', details: 'Unsupported format: application/pdf' } } });
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job.state).toBe('failed');
    expect(job.error).toBe('Strom could not start the import of this file (500): Unsupported format: application/pdf');
    await noTrace(jobId);
  });

  it('a file that plays but writes no segment ends failed and makes no clip', async () => {
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(() => mock.requests.some((r) => /\/start$/.test(r)));
    const out = mock.createdFlows.at(-1)!['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output');
    tams.writeMp4('imp-empty', out.properties.tags);
    tams.segments.delete('imp-empty-v');
    tams.segments.delete('imp-empty-a');
    await until(() => mock.eventSockets.size > 0);
    mock.sendTamsWriteFinished('flow-1');
    await settled(jobId);
    expect((await jobOf(jobId)).error).toContain('The file gave no video to import');
    expect(tams.flows.has('imp-empty')).toBe(false);
    await noTrace(jobId);
  });

  it('a file that gives sound but no picture ends failed and makes no clip', async () => {
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(() => mock.requests.some((r) => /\/start$/.test(r)));
    tams.writeMp4('imp-sound', mock.createdFlows.at(-1)!['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output').properties.tags);
    tams.segments.delete('imp-sound-v');
    await until(() => mock.eventSockets.size > 0);
    mock.sendTamsWriteFinished('flow-1');
    await settled(jobId);
    expect((await jobOf(jobId)).error).toContain('The file gave no video to import');
    expect(tams.flows.has('imp-sound')).toBe(false);
    await noTrace(jobId);
  });

  it.each<[string, ConstructorParameters<typeof MockStrom>[0], RegExp]>([
    ['has no eos_at_end property', { mediaPlayerProperties: ['mode', 'playlist'] }, /no eos_at_end property\. Update Strom/],
    ['has no media player definition', { mediaPlayerProperties: undefined }, /no eos_at_end property\. Update Strom/],
    ['cannot give the definition', { mediaPlayerStatus: 500 }, /media player definition answered 500/],
    ['has no offline property on its TAMS Output', { tamsOutputProperties: ['gateway_url'] }, /TAMS Output has no offline property\. Update Strom\. Nothing was downloaded\./],
    ['has no TAMS Output definition', { tamsOutputProperties: undefined }, /TAMS Output has no offline property\. Update Strom/],
    ['cannot give the TAMS Output definition', { tamsOutputStatus: 500 }, /TAMS Output definition answered 500/],
  ])('a Strom that %s fails the job before any download is asked for', async (_name, options, error) => {
    await app.close();
    await mock.close();
    await boot({ mock: options });
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await settled(jobId);
    const job = await jobOf(jobId);
    expect(job.state).toBe('failed');
    expect(job.error).toMatch(error);
    expect(mock.requests).not.toContain('POST /api/media/download');
    expect(mock.downloadRequests).toHaveLength(0);
    expect(mock.createdFlows).toHaveLength(0);
    await noTrace(jobId);
  });

  it('a flow that never ends is failed after the run limit', async () => {
    // runMs is 4 s in boot; this case needs a shorter one.
    await app.close();
    await mock.close();
    mock = new MockStrom({ timeScale: 0.02, mediaPlayerProperties: PLAYER, tamsOutputProperties: ['offline'] });
    const strom = new StromClient({ url: await mock.listen(), key: undefined });
    app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent', trustedStorageHosts: ['127.0.0.1'] }, db, { strom, stromEvents: new StromEvents(strom, 50), tams: tams as unknown as TamsClient, importTiming: { pollMs: 10, runMs: 150 } });
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(() => mock.requests.some((r) => /\/start$/.test(r)));
    tams.write('imp-late', mock.createdFlows.at(-1)!['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output').properties.tags);
    await settled(jobId);
    expect((await jobOf(jobId)).error).toBe('The import did not finish in time.');
    expect(tams.flows.has('imp-late')).toBe(false);
    await noTrace(jobId);
  });

  it('a cancel while downloading ends failed, cancels Strom\'s download and leaves nothing', async () => {
    mock.downloadDelayMs = 2000;
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(() => mock.downloads.length === 1);
    const res = await post(`/imports/${jobId}/cancel`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'failed', error: 'The import was cancelled.' });
    expect(mock.downloads[0]!.state).toBe('cancelled');
    expect(mock.createdFlows).toHaveLength(0);
    await noTrace(jobId);
    expect((await post(`/imports/${jobId}/cancel`)).statusCode).toBe(409);
  });

  it('a cancel while Strom has not yet answered the download request still cancels Strom\'s download', async () => {
    mock.downloadDelayMs = 2000;
    let answer!: () => void;
    mock.holdDownloadAnswer = new Promise<void>((r) => { answer = r; });
    const cancel = vi.spyOn(MediaImports.prototype, 'cancel');
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(() => mock.downloads.length === 1);
    const cancelling = post(`/imports/${jobId}/cancel`);
    // `cancel` marks the job before its first await, so once it has been called the answer can be let go.
    await until(() => cancel.mock.calls.length === 1);
    expect(mock.requests.some((r) => r.startsWith('DELETE /api/media/downloads/'))).toBe(false);
    answer();
    const res = await cancelling;
    cancel.mockRestore();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'failed', error: 'The import was cancelled.' });
    expect(mock.requests).toContain(`DELETE /api/media/downloads/${mock.downloads[0]!.job_id}`);
    expect(mock.downloads[0]!.state).toBe('cancelled');
    expect(mock.createdFlows).toHaveLength(0);
    await noTrace(jobId);
  });

  it('a cancel while importing takes the flow down and deletes the partial stream', async () => {
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await until(() => mock.requests.some((r) => /\/start$/.test(r)));
    tams.write('imp-half', mock.createdFlows.at(-1)!['blocks'].find((b: any) => b.block_definition_id === 'builtin.tams_output').properties.tags);
    const res = await post(`/imports/${jobId}/cancel`);
    expect(res.json()).toMatchObject({ state: 'failed', error: 'The import was cancelled.' });
    expect(tams.flows.has('imp-half')).toBe(false);
    expect(mock.requests).toContain('DELETE /api/flows/flow-1');
    await noTrace(jobId);
  });

  it('a waiting job can be cancelled and never runs; a running job cannot be dropped', async () => {
    mock.downloadDelayMs = 300;
    const id = await connection();
    const a = (await importOf('imports/match.mp4', id)).json().jobId as string;
    const b = (await importOf('imports/more/goal one.mov', id)).json().jobId as string;
    expect((await post(`/imports/${b}/cancel`)).json()).toMatchObject({ state: 'failed', error: 'The import was cancelled.' });
    expect((await app.inject({ method: 'DELETE', url: api(`/imports/${a}`) })).statusCode).toBe(409);
    await post(`/imports/${a}/cancel`);
    expect(mock.downloads).toHaveLength(1);
  });

  it('empties a folder an earlier run left in Strom\'s media folder when the API starts', async () => {
    mock.putMedia(`${IMPORT_DIR}/old-job/source.mp4`);
    await app.close();
    await boot();
    // The startup cleanup is not awaited by the route; it runs as the app is built.
    await until(() => ![...mock.media.keys()].some((k) => k.startsWith(IMPORT_DIR)));
    expect(mock.mediaDirs.has(`${IMPORT_DIR}/old-job`)).toBe(false);
  });
});

describe('refusing to start', () => {
  it('is 404 for a group that is not a replay, 422 for an unknown connection or a key outside the connection folder, 400 for a folder key', async () => {
    const id = await connection();
    expect((await post('/groups/nope/imports', { connectionId: id, key: 'imports/match.mp4' })).statusCode).toBe(404);
    expect((await importOf('imports/match.mp4', 'storageconn-nope')).json().error).toBe('No such storage connection.');
    const outside = await importOf('other/elsewhere.mp4', id);
    expect(outside.statusCode).toBe(422);
    expect(outside.json().error).toContain('under the connection');
    expect((await importOf('imports/more/', id)).statusCode).toBe(400);
    expect(mock.downloadRequests).toHaveLength(0);
  });

  it('is 503 without Strom', async () => {
    await app.close();
    app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent', trustedStorageHosts: ['127.0.0.1'] }, db, { tams: tams as unknown as TamsClient });
    const id = await connection();
    expect((await importOf('imports/match.mp4', id)).statusCode).toBe(503);
  });

  it('refuses a 21st job', async () => {
    mock.downloadDelayMs = 5000;
    const id = await connection();
    for (let i = 0; i < 20; i++) expect((await importOf('imports/match.mp4', id)).statusCode).toBe(202);
    expect((await importOf('imports/match.mp4', id)).statusCode).toBe(409);
  });
});

describe('what the imported clip does afterwards', () => {
  async function importOne(): Promise<string> {
    const id = await connection();
    const jobId = (await importOf('imports/match.mp4', id)).json().jobId as string;
    await finishRun('imp-1');
    await settled(jobId);
    expect((await jobOf(jobId)).state).toBe('finished');
    return (await clipsOf())[0]!['id'] as string;
  }

  it('is still listed after a restart (a new app on the same database), and the imported field survives', async () => {
    const clipId = await importOne();
    await app.close();
    await mock.close();
    await boot();
    const clips = await clipsOf();
    expect(clips.map((c) => c['id'])).toEqual([clipId]);
    expect(clips[0]).toMatchObject({ name: 'match.mp4', imported: true, streamId: 'imp-1' });
    // The jobs were in memory.
    expect((await app.inject(api('/imports'))).json()).toEqual([]);
    // A patch keeps the field.
    const patched = await app.inject({ method: 'PATCH', url: api(`/clips/${encodeURIComponent(clipId)}`), payload: { name: 'Match' } });
    expect(patched.json()).toMatchObject({ name: 'Match', imported: true });
  });

  it('deletes its stream from the store with its last clip (#237)', async () => {
    const clipId = await importOne();
    expect((await app.inject({ method: 'DELETE', url: api(`/clips/${encodeURIComponent(clipId)}`) })).statusCode).toBe(204);
    expect(tams.flows.has('imp-1')).toBe(false);
    expect(tams.flows.has('cam-1')).toBe(true);
  });

  it('plays and exports in a playlist between two camera clips, with the imported stream as that entry\'s source', async () => {
    await app.close();
    await mock.close();
    await boot({ mock: { mediaPlayerProperties: [...PLAYER, 'source', 'clips'] } });
    const importedClip = await importOne();
    const cam = async (name: string, streamId: string, from: number) => (await post('/clips', { groupId: 'g1', name, streamId, inT: sec(T0 + from), outT: sec(T0 + from + 4) })).json().id as string;
    const a = await cam('Goal', 'cam-1', 0);
    const b = await cam('Save', 'cam-2', 10);
    const playlist = (await post('/playlists', { groupId: 'g1', name: 'Mixed', autoPlay: true, items: [{ clipId: a }, { clipId: importedClip }, { clipId: b }] })).json().id as string;

    // Played: the same cue path as for camera clips, the imported stream as the second entry's source, over its own extent.
    const started = await app.inject({ method: 'PUT', url: api('/groups/g1/playback/playlist'), payload: { playlistId: playlist } });
    expect(started.statusCode).toBe(200);
    await until(async () => (await app.inject(api('/groups/g1/playback/playlist'))).json().state === 'finished');
    const cues = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
    expect(cues.map((c) => c['source'])).toEqual(['tams+https://gw.test/flows/cam-1', 'tams+https://gw.test/flows/imp-1', 'tams+https://gw.test/flows/cam-2']);
    expect(cues[1]).toMatchObject({ in: { t: sec(100) }, out: { t: sec(160) } });

    // Exported: the flow that is built lists the imported stream as that entry's source.
    const exported = await post(`/playlists/${encodeURIComponent(playlist)}/export`);
    expect(exported.statusCode).toBe(202);
    await until(() => mock.createdFlows.length >= 2);
    const player = mock.createdFlows.at(-1)!['blocks'].find((blk: any) => blk.block_definition_id === 'builtin.media_player').properties;
    expect(JSON.parse(player['clips']).map((c: any) => c.source)).toEqual(['tams+https://gw.test/flows/cam-1', 'tams+https://gw.test/flows/imp-1', 'tams+https://gw.test/flows/cam-2']);
    expect(JSON.parse(player['clips'])[1]).toMatchObject({ in: sec(100), out: sec(160) });
    await app.inject({ method: 'DELETE', url: api(`/exports/${exported.json().jobId}`) });
  });
});
