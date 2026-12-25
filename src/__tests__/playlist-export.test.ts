import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/index.js';
import { PlaylistExports, offlineClips } from '../lib/playlist-export.js';
import type { RunnerItem } from '../lib/playlist-runner.js';
import { StromClient, recorderHasCompactMp4 } from '../lib/strom.js';
import { StromEvents, type StromEvent } from '../lib/strom-events.js';
import { TamsHttpError, type TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { MockStrom, type MockOptions } from './mock-strom.js';

/** In-memory nano stand-in that honours equality selectors. */
function fakeDb(): Db {
  const store = new Map<string, Record<string, unknown>>();
  let n = 0;
  const err = (statusCode: number) => Object.assign(new Error(String(statusCode)), { statusCode });
  const docs = {
    config: { db: 'test' },
    insert: async (doc: Record<string, unknown>) => {
      const cur = store.get(doc['_id'] as string);
      if (cur && cur['_rev'] !== doc['_rev']) throw err(409);
      const rev = `${++n}-x`;
      store.set(doc['_id'] as string, { ...doc, _rev: rev });
      return { ok: true, id: doc['_id'], rev };
    },
    get: async (id: string) => {
      const d = store.get(id);
      if (!d) throw err(404);
      return { ...d };
    },
    destroy: async (id: string) => {
      if (!store.delete(id)) throw err(404);
      return { ok: true };
    },
    find: async ({ selector }: { selector: Record<string, unknown> }) => ({
      docs: [...store.values()].filter((d) => Object.entries(selector).every(([k, v]) => (typeof v === 'object' && v !== null ? true : d[k] === v))),
    }),
  };
  return { server: { db: { get: async () => ({}) } }, docs } as unknown as Db;
}

const sec = (s: number) => (BigInt(s) * 1_000_000_000n).toString();
const T0 = 1_800_000_000;
const until = async (check: () => Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

let mock: MockStrom;
let db: Db;
let app: Awaited<ReturnType<typeof buildServer>>;
type Reply = { statusCode: number; json: () => Record<string, any> };
const post = async (path: string, payload: object): Promise<Reply> => (await app.inject({ method: 'POST', url: `/api/v1${path}`, payload })) as unknown as Reply;

let mockUrl = '';
/** Set by a test before `setup`: the mock acts like a Strom without channel selection. */
let refuseAudioTracks = false;
/** Set by a test before `setup`: more options for the mock (the media player definition, #182). */
let mockExtra: Partial<MockOptions> = {};
/** Set by a test before `setup`: how long the export waits for the group's media (#220). */
let startTiming: { timeoutMs: number; pollMs: number } | undefined;

async function setup(withClipPlayer: boolean, features?: string[], tamsGet?: (path: string) => Promise<unknown>, timeScale = 0.02) {
  mock = new MockStrom({ timeScale, refuseAudioTracks, ...mockExtra, ...(features ? { features } : {}) });
  mock.addGroup('f1', 'studio-g1');
  if (withClipPlayer) {
    mock.addGroup('f1', 'studio-g1-a');
  }
  mockUrl = await mock.listen();
  const strom = new StromClient({ url: mockUrl, key: undefined });
  db = fakeDb();
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, { strom, stromEvents: new StromEvents(strom, 50), ...(startTiming ? { startTiming } : {}), tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}`, ...(tamsGet ? { get: tamsGet } : {}) } as unknown as TamsClient });
}

async function library(autoPlay = true) {
  const clip = async (name: string, streamId: string, from: number, len: number) =>
    (await post('/clips', { groupId: 'g1', name, streamId, inT: sec(T0 + from), outT: sec(T0 + from + len) })).json().id as string;
  const a = await clip('A', 'cam-1', 0, 4);
  const b = await clip('B', 'cam-2', 10, 6);
  const pl = (await post('/playlists', { groupId: 'g1', name: 'Highlights', autoPlay, items: [{ clipId: a }, { clipId: b, speed: 0.5 }] })).json();
  return { a, b, playlist: pl.id as string };
}

afterEach(async () => {
  vi.useRealTimers();
  mockExtra = {};
  startTiming = undefined;
  await mock?.close();
});


const exp = (p: string) => `/api/v1${p}`;
const jobState = async (id: string) => (await app.inject(exp(`/exports/${id}`))).json();
const finished = async (id: string) => until(async () => ['finished', 'failed'].includes((await jobState(id)).state));

const mediaKeys = () => [...mock.media.keys()];

describe('exporting a playlist as an MP4', () => {
  beforeEach(() => setup(true));

  it('plays the enabled entries in a flow of its own, then hands over the file named after the playlist', async () => {
    const { a, b } = await library();
    const pl = (await post('/playlists', { groupId: 'g1', name: 'Best tricks', autoPlay: true, items: [{ clipId: a, audio: false }, { clipId: b, speed: 0.5, enabled: false }, { clipId: b, speed: 0.5 }] })).json().id;
    const started = await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(pl)}/export`) });
    expect(started.statusCode).toBe(202);
    const job = started.json();
    // 4 s at full speed plus 6 s at half speed.
    expect(job).toMatchObject({ state: 'starting', progress: 0, totalMs: 16_000, playlistId: pl });
    const mid = await jobState(job.jobId);
    expect(mid.progress).toBeGreaterThanOrEqual(0);
    expect(mid.progress).toBeLessThan(1);
    await finished(job.jobId);
    expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', progress: 1 });

    // Its own flow, with a recorder that writes one MP4 and no SRT or WHEP: the replay flow `f1` is untouched.
    expect(mock.createdFlows).toHaveLength(1);
    const blocks = mock.createdFlows[0]!['blocks'] as { block_definition_id: string; properties: Record<string, unknown> }[];
    expect(blocks.map((x) => x.block_definition_id).sort()).toEqual(['builtin.audioenc', 'builtin.media_player', 'builtin.recorder', 'builtin.videoenc']);
    expect(blocks.find((x) => x.block_definition_id === 'builtin.recorder')!.properties).toMatchObject({ container: 'mp4', max_size_time_secs: 0, max_size_mb: 0 });
    expect(mock.requests).toContain('POST /api/flows/flow-1/start');
    expect(mock.requests).toContain('DELETE /api/flows/flow-1');
    // The same cues as a playback would send: disabled entry left out, speed per entry.
    const cues = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
    expect(cues.map((c) => [c['source'], c['speed']])).toEqual([['tams+https://gw.test/flows/cam-1', undefined], ['tams+https://gw.test/flows/cam-2', 0.5]]);
    expect(cues[1]).toMatchObject({ in: { t: sec(T0 + 10) }, out: { t: sec(T0 + 16) } });
    // Audio per entry: off for the first, on for the second.
    expect(mock.audioCommands.map((c) => c['on'])).toEqual([false, true]);

    const file = await app.inject(exp(`/exports/${job.jobId}/file`));
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('video/mp4');
    expect(file.headers['content-disposition']).toContain('filename="Best tricks.mp4"');
    expect(file.body).toBe('MP4-BYTES');
  });

  it('has the clip once for each row that is on, also two in a row (#300)', async () => {
    const { a, b } = await library();
    const pl = (await post('/playlists', { groupId: 'g1', name: 'Bumpers', autoPlay: true, items: [{ clipId: a }, { clipId: a }, { clipId: a, enabled: false }, { clipId: b }, { clipId: a }] })).json().id;
    const job = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(pl)}/export`) })).json();
    expect(job.totalMs).toBe(18_000); // three rows of 4 s and one of 6 s
    await finished(job.jobId);
    expect((await jobState(job.jobId)).state).toBe('finished');
    const cues = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
    const flow = (cam: string) => `tams+https://gw.test/flows/${cam}`;
    expect(cues.map((c) => c['source'])).toEqual([flow('cam-1'), flow('cam-1'), flow('cam-2'), flow('cam-1')]);
  });

  it('plays each entry\'s channels, as a playback does (ADR-0022)', async () => {
    const { a, b } = await library();
    const pl = (await post('/playlists', { groupId: 'g1', name: 'Channels', autoPlay: true, items: [{ clipId: a, audioChannels: [0, 2] }, { clipId: b, audioChannels: [] }, { clipId: b, audioChannels: [3] }] })).json().id;
    const job = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(pl)}/export`) })).json();
    await finished(job.jobId);
    expect(mock.audioCommands).toEqual([
      { cmd: 'audio', on: true, audio_tracks: [0, 2] },
      { cmd: 'audio', on: false, audio_tracks: [] },
      { cmd: 'audio', on: true, audio_tracks: [3] },
      { cmd: 'audio', on: true }, // the run is over on a selection: the group is given back its channels (#200)
    ]);
  });

  it('exports with each entry\'s on/off alone on a Strom that refuses audio_tracks (#186)', async () => {
    await app.close();
    await mock.close();
    refuseAudioTracks = true;
    try { await setup(false); } finally { refuseAudioTracks = false; }
    const { a, b } = await library();
    const pl = (await post('/playlists', { groupId: 'g1', name: 'Channels', autoPlay: true, items: [{ clipId: a, audioChannels: [0, 2] }, { clipId: b, audioChannels: [] }] })).json().id;
    const job = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(pl)}/export`) })).json();
    await finished(job.jobId);
    expect(mock.audioAccepted).toEqual([{ cmd: 'audio', on: true }, { cmd: 'audio', on: false }, { cmd: 'audio', on: true }]);
  });

  it('refuses a playlist that plays for more than 10 minutes, counting each entry at its speed', async () => {
    const long = (await post('/clips', { groupId: 'g1', name: 'Long', streamId: 'cam-1', inT: sec(T0), outT: sec(T0 + 400) })).json().id;
    const ok = (await post('/playlists', { groupId: 'g1', name: 'Ok', items: [{ clipId: long }] })).json().id;
    const slow = (await post('/playlists', { groupId: 'g1', name: 'Slow', items: [{ clipId: long, speed: 0.5 }] })).json().id;
    const refused = await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(slow)}/export`) });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error).toMatch(/13 min 20 s.*10 min 0 s/);
    expect(mock.createdFlows).toHaveLength(0);
    expect((await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(ok)}/export`) })).statusCode).toBe(202);
  });

  it('queues a second export while one runs and keeps the finished file when the next starts', async () => {
    const { playlist } = await library();
    const post1 = () => app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) });
    const first = (await post1()).json();
    const second = await post1();
    expect(second.statusCode).toBe(202);
    expect(second.json()).toMatchObject({ state: 'waiting', name: 'Highlights', clips: 2 });
    await finished(second.json().jobId);
    expect(await jobState(first.jobId)).toMatchObject({ state: 'finished' });
    // Both files are kept until they are downloaded.
    expect(mediaKeys()).toHaveLength(2);
  });

  it('fails with the reason when Strom writes no file, and tears the flow down', async () => {
    mock.writeNoFile = true;
    const { playlist } = await library();
    const job = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) })).json();
    await finished(job.jobId);
    expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: 'Strom wrote no file for the export.' });
    expect(mock.requests).toContain('DELETE /api/flows/flow-1');
    const file = await app.inject(exp(`/exports/${job.jobId}/file`));
    expect(file.statusCode).toBe(409);
    expect(file.json().error).toMatch(/Strom wrote no file/);
  });

  describe('exporting one clip (#183)', () => {
    const clipExport = (id: string) => app.inject({ method: 'POST', url: exp(`/clips/${encodeURIComponent(id)}/export`) });
    const newClip = async (extra: object, len = 6) =>
      (await post('/clips', { groupId: 'g1', name: 'Goal: 1/2', streamId: 'cam-2', inT: sec(T0 + 10), outT: sec(T0 + 10 + len), ...extra })).json().id as string;

    it('plays the clip at its camera, In, Out, saved speed and channels, and names the file after the clip', async () => {
      const id = await newClip({ speed: 0.5, audioChannels: [1, 2] });
      const started = await clipExport(id);
      expect(started.statusCode).toBe(202);
      const job = started.json();
      expect(job).toMatchObject({ kind: 'clip', clipId: id, name: 'Goal: 1/2', clips: 1, totalMs: 12_000, state: 'starting' });
      expect(job.playlistId).toBeUndefined();
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', kind: 'clip' });
      const cues = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
      expect(cues).toHaveLength(1);
      expect(cues[0]).toMatchObject({ source: 'tams+https://gw.test/flows/cam-2', in: { t: sec(T0 + 10) }, out: { t: sec(T0 + 16) } });
      expect(mock.audioCommands[0]).toEqual({ cmd: 'audio', on: true, audio_tracks: [1, 2] });
      const file = await app.inject(exp(`/exports/${job.jobId}/file`));
      expect(file.statusCode).toBe(200);
      expect(file.headers['content-disposition']).toContain('filename="Goal 1 2.mp4"');
    });

    it('reads the audio flag of a clip that has no channel list: off is silent', async () => {
      const id = await newClip({ audio: false });
      const job = (await clipExport(id)).json();
      await finished(job.jobId);
      expect(mock.audioCommands[0]).toMatchObject({ cmd: 'audio', on: false });
    });

    it('adds a waiting row when another export runs, and lists it with its kind', async () => {
      const { playlist } = await library();
      const first = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) })).json();
      expect(first).toMatchObject({ kind: 'playlist', playlistId: playlist });
      const second = await clipExport(await newClip({}));
      expect(second.statusCode).toBe(202);
      expect(second.json()).toMatchObject({ state: 'waiting', kind: 'clip', clips: 1 });
      const list = (await app.inject(exp('/exports'))).json();
      expect(list.map((j: { kind: string }) => j.kind)).toEqual(['playlist', 'clip']);
      await finished(second.json().jobId);
    });

    it('refuses over 10 minutes (422), 20 jobs (409) and a clip that is gone (404)', async () => {
      expect((await clipExport('clip:nope')).statusCode).toBe(404);
      const long = await newClip({}, 700);
      const refused = await clipExport(long);
      expect(refused.statusCode).toBe(422);
      expect(refused.json().error).toMatch(/The clip plays for 11 min 40 s/);
      const id = await newClip({}, 2);
      for (let i = 0; i < 20; i++) expect((await clipExport(id)).statusCode).toBe(202);
      expect((await clipExport(id)).statusCode).toBe(409);
    });
  });

  describe('waiting for the group\'s media (#220)', () => {
    const exportOf = async (playlist: string) => (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) })).json();

    it('does not cue before the group has media, and finishes once it does', async () => {
      await mock.close();
      mockExtra = { groupReadyAfterMs: 300 };
      startTiming = { timeoutMs: 5000, pollMs: 20 };
      await setup(true);
      const { playlist } = await library();
      const t0 = Date.now();
      const job = await exportOf(playlist);
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished' });
      expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
      // Two cameras: the cue and the next one went out, and no command was refused for the missing media.
      expect(mock.commands.filter((c) => c['cmd'] === 'cue')).toHaveLength(1);
      expect(mock.commands.some((c) => c['cmd'] === 'cue_next')).toBe(true);
      expect((await app.inject(exp(`/exports/${job.jobId}/file`))).statusCode).toBe(200);
    });

    it('fails within the wait, with a clear message, when the group never gets media; flow torn down, slot freed', async () => {
      await mock.close();
      mockExtra = { groupReadyAfterMs: Infinity };
      startTiming = { timeoutMs: 200, pollMs: 20 };
      await setup(true);
      const { playlist } = await library();
      const job = await exportOf(playlist);
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: expect.stringMatching(/did not get its media within/) });
      expect(mock.commands).toHaveLength(0);
      expect(mock.requests).toContain('DELETE /api/flows/flow-1');
      // The slot is free: the next export starts (and fails the same way) at once.
      const next = await exportOf(playlist);
      expect(next.state).toBe('starting');
      await finished(next.jobId);
    });

    it('puts Strom\'s reason in the error of a refused cue', async () => {
      await mock.close();
      // The group has media, yet the cue is refused: what is tested is that the refusal's reason reaches the job.
      mockExtra = { refuseCue: { status: 409, error: 'conflict', details: 'the group\'s time domain is not known yet' } };
      await setup(true);
      const { playlist } = await library();
      const job = await exportOf(playlist);
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: expect.stringContaining('conflict (the group\'s time domain is not known yet)') });
      expect(mock.requests).toContain('DELETE /api/flows/flow-1');
    });
  });

  it('fails when Strom will not start the flow', async () => {
    await mock.close();
    mock = new MockStrom({ failStart: { error: 'no encoder' } });
    mockUrl = await mock.listen();
    app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, { strom: new StromClient({ url: mockUrl, key: undefined }), tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient });
    const { playlist } = await library();
    const job = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) })).json();
    await finished(job.jobId);
    expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: expect.stringContaining('would not start the export') });
    expect(mock.requests).toContain('DELETE /api/flows/flow-1');
  });

  it('answers 404 for a playlist that is not there and 409 for one with nothing enabled', async () => {
    expect((await app.inject({ method: 'POST', url: exp('/playlists/playlist:nope/export') })).statusCode).toBe(404);
    const { a } = await library();
    const off = (await post('/playlists', { groupId: 'g1', name: 'Off', items: [{ clipId: a, enabled: false }] })).json().id;
    const res = await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(off)}/export`) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/no enabled clips/);
  });
});

describe('export cleanup (ADR-0023)', () => {
  const startExport = async (playlist: string) => (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) })).json();
  const dirsLeft = () => [...mock.mediaDirs].filter((d) => d.startsWith('open-replay-exports/'));

  describe('during a run', () => {
    beforeEach(() => setup(true));

    it('deletes the file and its folder once the download has ended in full, and answers 410 after', async () => {
      const { playlist } = await library();
      const job = await startExport(playlist);
      await finished(job.jobId);
      expect(mediaKeys()).toHaveLength(1);
      expect((await app.inject(exp(`/exports/${job.jobId}/file`))).body).toBe('MP4-BYTES');
      await until(async () => mediaKeys().length === 0);
      await until(async () => dirsLeft().length === 0);
      expect(mock.requests).toContain(`DELETE /api/media/directory/open-replay-exports/${job.jobId}`);
      const again = await app.inject(exp(`/exports/${job.jobId}/file`));
      expect(again.statusCode).toBe(410);
      expect(again.json().error).toBe('That export has expired. Export again.');
      // The job itself is still listed, as finished and downloaded, also in the list a reload reads.
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', fileGone: 'downloaded' });
      expect(await jobState(job.jobId)).not.toHaveProperty('error');
      expect((await app.inject(exp('/exports'))).json()).toMatchObject([{ jobId: job.jobId, state: 'finished', fileGone: 'downloaded' }]);
      const retried = await app.inject({ method: 'POST', url: exp(`/exports/${job.jobId}/retry`) });
      expect(retried.statusCode).toBe(409);
      expect(retried.json().error).toBe('That export has expired. Export again.');
    });

    it('keeps the file when the download is aborted', async () => {
      const { playlist } = await library();
      const job = await startExport(playlist);
      await finished(job.jobId);
      // A file too big to be sent before the client goes away.
      mock.media.set(mediaKeys()[0]!, Buffer.alloc(64 * 1024 * 1024));
      await app.listen({ port: 0, host: '127.0.0.1' });
      const port = (app.server.address() as { port: number }).port;
      const ac = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/exports/${job.jobId}/file`, { signal: ac.signal });
      expect(res.status).toBe(200);
      await res.body!.getReader().read();
      ac.abort();
      await new Promise((r) => setTimeout(r, 100));
      expect(mediaKeys()).toHaveLength(1);
      expect(await jobState(job.jobId)).not.toHaveProperty('fileGone');
      expect((await app.inject(exp(`/exports/${job.jobId}/file`))).statusCode).toBe(200);
    });

    it('reports expired, not downloaded, when an aborted download is followed by the timeout', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
      const { playlist } = await library();
      const job = await startExport(playlist);
      await finished(job.jobId);
      mock.media.set(mediaKeys()[0]!, Buffer.alloc(64 * 1024 * 1024));
      await app.listen({ port: 0, host: '127.0.0.1' });
      const port = (app.server.address() as { port: number }).port;
      const ac = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/exports/${job.jobId}/file`, { signal: ac.signal });
      await res.body!.getReader().read();
      ac.abort();
      await vi.advanceTimersByTimeAsync(15 * 60 * 1000 + 1000);
      await until(async () => mediaKeys().length === 0);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', fileGone: 'expired' });
    });

    it('deletes the file 15 minutes after the export finished', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
      const { playlist } = await library();
      const job = await startExport(playlist);
      await finished(job.jobId);
      await vi.advanceTimersByTimeAsync(15 * 60 * 1000 - 1000);
      expect(mediaKeys()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2000);
      await until(async () => mediaKeys().length === 0);
      expect(dirsLeft()).toEqual([]);
      expect((await app.inject(exp(`/exports/${job.jobId}/file`))).statusCode).toBe(410);
    });

    it('answers 404 for a job it never had', async () => {
      expect((await app.inject(exp('/exports/nope/file'))).statusCode).toBe(404);
    });

    it('clears old job folders before an export and leaves other folders alone', async () => {
      mock.putMedia('open-replay-exports/old1/export_1.mp4');
      mock.putMedia('open-replay-exports/old2/export_2.mp4');
      mock.putMedia('recordings/keep.mp4');
      mock.putMedia('open-replay-exports/loose.txt');
      const { playlist } = await library();
      const job = await startExport(playlist);
      await finished(job.jobId);
      expect(mediaKeys().sort()).toEqual([`open-replay-exports/${job.jobId}/export_20261215_120000_00000.mp4`, 'open-replay-exports/loose.txt', 'recordings/keep.mp4'].sort());
      expect(dirsLeft()).toEqual([`open-replay-exports/${job.jobId}`]);
      expect(mock.mediaDirs.has('recordings')).toBe(true);
    });

    it('still exports when the cleanup fails', async () => {
      mock.putMedia('open-replay-exports/old1/export_1.mp4');
      mock.failDelete.add('open-replay-exports/old1/export_1.mp4');
      const { playlist } = await library();
      const job = await startExport(playlist);
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished' });
      // The folder is not deleted while its file is still in it.
      expect(mock.requests).not.toContain('DELETE /api/media/directory/open-replay-exports/old1');
    });

    it('treats a missing export folder as already clean', async () => {
      expect(mock.mediaDirs.size).toBe(0);
      const { playlist } = await library();
      const job = await startExport(playlist);
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished' });
    });
  });

  it('empties the export folder when the API starts, and leaves other folders alone', async () => {
    mock = new MockStrom({});
    mock.putMedia('open-replay-exports/a/export_1.mp4');
    mock.putMedia('open-replay-exports/b/export_2.mp4');
    mock.putMedia('recordings/keep.mp4');
    mockUrl = await mock.listen();
    app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, fakeDb(), { strom: new StromClient({ url: mockUrl, key: undefined }), tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient });
    await until(async () => dirsLeft().length === 0);
    expect(mediaKeys()).toEqual(['recordings/keep.mp4']);
    expect(mock.mediaDirs.has('recordings')).toBe(true);
    expect(mock.mediaDirs.has('open-replay-exports')).toBe(true);
  });
});

describe('the export queue (#192)', () => {
  const startExport = async (playlist: string) => app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) });
  const list = async () => ((await app.inject(exp('/exports'))).json() as Record<string, any>[]);
  const states = async () => (await list()).map((j) => j['state']);
  const del = (id: string) => app.inject({ method: 'DELETE', url: exp(`/exports/${id}`) });
  const settled = async () => until(async () => (await states()).every((st) => st === 'finished' || st === 'failed'));

  describe('quick runs', () => {
    beforeEach(() => setup(true));

    it('runs three exports one after another in the order they came in, one at a time', async () => {
      const { playlist } = await library();
      const ids = [] as string[];
      for (let i = 0; i < 3; i++) ids.push((await startExport(playlist)).json().jobId);
      expect(await states()).toEqual(['starting', 'waiting', 'waiting']);
      expect((await list()).map((j) => j['jobId'])).toEqual(ids);
      expect((await list())[0]).toMatchObject({ name: 'Highlights', clips: 2, totalMs: 16_000 });
      // Never two flows at once: each flow is deleted before the next is created.
      await settled();
      expect(await states()).toEqual(['finished', 'finished', 'finished']);
      const seq = mock.requests.filter((r) => r === 'POST /api/flows' || /^DELETE \/api\/flows\/flow-\d+$/.test(r));
      expect(seq).toEqual(['POST /api/flows', 'DELETE /api/flows/flow-1', 'POST /api/flows', 'DELETE /api/flows/flow-2', 'POST /api/flows', 'DELETE /api/flows/flow-3']);
    });

    it('keeps every finished file until it is downloaded, and the cleanup before a run leaves them', async () => {
      const { playlist } = await library();
      const ids = [] as string[];
      for (let i = 0; i < 3; i++) ids.push((await startExport(playlist)).json().jobId);
      await settled();
      expect(mediaKeys()).toHaveLength(3);
      expect((await app.inject(exp(`/exports/${ids[1]}/file`))).body).toBe('MP4-BYTES');
      await until(async () => mediaKeys().length === 2);
      expect(mediaKeys().some((k) => k.includes(ids[1]!))).toBe(false);
      expect((await app.inject(exp(`/exports/${ids[0]}/file`))).body).toBe('MP4-BYTES');
    });

    it('drops a finished job and deletes its file', async () => {
      const { playlist } = await library();
      const id = (await startExport(playlist)).json().jobId;
      await finished(id);
      expect(mediaKeys()).toHaveLength(1);
      expect((await del(id)).statusCode).toBe(204);
      expect(mediaKeys()).toHaveLength(0);
      expect(await list()).toEqual([]);
      expect((await del(id)).statusCode).toBe(404);
    });

    it('keeps a finished file for 15 minutes while later jobs run, then reports it expired in the list', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
      const { playlist } = await library();
      const id = (await startExport(playlist)).json().jobId;
      await finished(id);
      await vi.advanceTimersByTimeAsync(15 * 60 * 1000 + 1000);
      await until(async () => mediaKeys().length === 0);
      expect(await list()).toMatchObject([{ jobId: id, state: 'finished', fileGone: 'expired' }]);
      expect((await list())[0]).not.toHaveProperty('error');
    });

    it('refuses the 21st job with a clear message', async () => {
      const { playlist } = await library();
      for (let i = 0; i < 20; i++) expect((await startExport(playlist)).statusCode).toBe(202);
      const over = await startExport(playlist);
      expect(over.statusCode).toBe(409);
      expect(over.json().error).toMatch(/20 exports/);
      expect(await list()).toHaveLength(20);
      // Cancel the queue so the test ends quickly.
      for (const j of (await list()).reverse()) await del(j['jobId']);
      expect(await list()).toEqual([]);
    });

    it('answers an empty list when nothing was exported', async () => {
      expect(await list()).toEqual([]);
    });
  });

  describe('cancel', () => {
    // Real-time runs: a 16 s playlist takes 16 s, long enough to cancel in.
    beforeEach(() => setup(true, undefined, undefined, 1));

    it('a waiting job never runs, and the one running goes on', async () => {
      const { playlist } = await library();
      const first = (await startExport(playlist)).json().jobId;
      const second = (await startExport(playlist)).json().jobId;
      const third = (await startExport(playlist)).json().jobId;
      await until(async () => (await jobState(first)).state === 'running');
      expect((await del(second)).statusCode).toBe(204);
      expect((await list()).map((j) => j['jobId'])).toEqual([first, third]);
      expect(await states()).toEqual(['running', 'waiting']);
      expect((await del(first)).statusCode).toBe(204);
      // The third started in its place; the second never did.
      expect(await states()).toEqual(['starting']);
      await until(async () => mock.createdFlows.length === 2);
      expect((await del(third)).statusCode).toBe(204);
      expect(mock.createdFlows).toHaveLength(2);
    });

    it('a running job is stopped, its flow torn down and its folder emptied, and the next one starts', async () => {
      const { playlist } = await library();
      const first = (await startExport(playlist)).json().jobId;
      const second = (await startExport(playlist)).json().jobId;
      await until(async () => (await jobState(first)).state === 'running');
      expect((await del(first)).statusCode).toBe(204);
      expect(mock.requests).toContain('DELETE /api/flows/flow-1');
      expect(mediaKeys().filter((k) => k.includes(first))).toEqual([]);
      expect((await jobState(first))).toMatchObject({ error: 'No such export.' });
      await until(async () => mock.createdFlows.length === 2);
      expect((await list()).map((j) => [j['jobId'], j['state']].join(' ')).map((x) => x.split(' ')[0])).toEqual([second]);
      expect(['starting', 'running']).toContain((await jobState(second)).state);
      await del(second);
    });

    it('cancelling a job that is still being set up does not leave a flow behind', async () => {
      const { playlist } = await library();
      const first = (await startExport(playlist)).json().jobId;
      expect((await del(first)).statusCode).toBe(204);
      expect(await list()).toEqual([]);
      // Whatever flow was created is deleted again.
      expect(mock.requests.filter((r) => r === 'POST /api/flows').length).toBe(mock.requests.filter((r) => /^DELETE \/api\/flows\/flow-\d+$/.test(r)).length);
    });
  });
});

describe('offline export with one media player (#182)', () => {
  const CLIPS = ['mode', 'source', 'clips'];
  const startExport = async (playlist: string) => (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) })).json();
  const playerOf = (flow: Record<string, any>) => (flow['blocks'] as { block_definition_id: string; properties: Record<string, any> }[]).find((b) => b.block_definition_id === 'builtin.media_player')!.properties;
  /** Wait for the offline flow to be started and the API to listen, then end its stream as Strom does. */
  const endStream = async (flowId = 'flow-1') => {
    await until(async () => mock.requests.includes(`POST /api/flows/${flowId}/start`) && mock.eventSockets.size > 0);
    mock.sendPipelineEos(flowId);
  };
  const oneCamera = async (entries: object[]) => {
    const clip = async (name: string, from: number, len: number) => (await post('/clips', { groupId: 'g1', name, streamId: 'cam-1', inT: sec(T0 + from), outT: sec(T0 + from + len) })).json().id as string;
    const a = await clip('A', 0, 4);
    const b = await clip('B', 10, 6);
    const ids = { a, b } as Record<string, string>;
    const items = entries.map((e) => { const { clip: c, ...rest } = e as { clip: string }; return { clipId: ids[c]!, ...rest }; });
    return (await post('/playlists', { groupId: 'g1', name: 'One camera', autoPlay: true, items })).json().id as string;
  };

  describe('through the route', () => {
    beforeEach(() => { mockExtra = { mediaPlayerProperties: CLIPS }; return setup(true); });

    it('renders one camera with one offline player and no runner, and finishes on the end of the stream', async () => {
      const pl = await oneCamera([{ clip: 'a', audioChannels: [0, 2] }, { clip: 'b', speed: 0.5, enabled: false }, { clip: 'b', speed: 0.5, audioChannels: [] }, { clip: 'a' }]);
      const job = await startExport(pl);
      await endStream();
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', progress: 1 });
      const flow = mock.createdFlows[0]!;
      const props = playerOf(flow);
      expect(props).toMatchObject({ mode: 'timeline', pacing: 'offline', audio: true, source: 'tams+https://gw.test/flows/cam-1' });
      expect(props).not.toHaveProperty('group');
      expect(JSON.parse(props['clips'])).toEqual([
        { source: 'tams+https://gw.test/flows/cam-1', in: sec(T0), out: sec(T0 + 4), speed: 1, audio_tracks: [0, 2] },
        { source: 'tams+https://gw.test/flows/cam-1', in: sec(T0 + 10), out: sec(T0 + 16), speed: 0.5, audio_tracks: [] },
        { source: 'tams+https://gw.test/flows/cam-1', in: sec(T0), out: sec(T0 + 4), speed: 1 },
      ]);
      // The encoders and the recorder are as in the real-time flow, and nothing was cued.
      expect((flow['blocks'] as { block_definition_id: string }[]).map((b) => b.block_definition_id).sort()).toEqual(['builtin.audioenc', 'builtin.media_player', 'builtin.recorder', 'builtin.videoenc']);
      expect(mock.commands).toEqual([]);
      expect(mock.requests).toContain('DELETE /api/flows/flow-1');
      const file = await app.inject(exp(`/exports/${job.jobId}/file`));
      expect(file.body).toBe('MP4-BYTES');
    });

    it('renders entries of several cameras with one offline player, a source on each item', async () => {
      const { a, b } = await library();
      const pl = (await post('/playlists', { groupId: 'g1', name: 'Mixed', autoPlay: true, items: [{ clipId: a, audioChannels: [1] }, { clipId: b, speed: 0.5 }, { clipId: a, enabled: false }, { clipId: a }] })).json().id;
      const job = await startExport(pl);
      await endStream();
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', path: 'offline' });
      expect(mock.createdFlows).toHaveLength(1);
      const props = playerOf(mock.createdFlows[0]!);
      expect(props).toMatchObject({ pacing: 'offline', source: 'tams+https://gw.test/flows/cam-1' });
      expect(props).not.toHaveProperty('group');
      expect(props).not.toHaveProperty('layout_changes');
      expect(JSON.parse(props['clips'])).toEqual([
        { source: 'tams+https://gw.test/flows/cam-1', in: sec(T0), out: sec(T0 + 4), speed: 1, audio_tracks: [1] },
        { source: 'tams+https://gw.test/flows/cam-2', in: sec(T0 + 10), out: sec(T0 + 16), speed: 0.5 },
        { source: 'tams+https://gw.test/flows/cam-1', in: sec(T0), out: sec(T0 + 4), speed: 1 },
      ]);
      expect(mock.commands).toEqual([]);
    });

    it('uses the first enabled entry\'s camera as the player source', async () => {
      const { a, b } = await library();
      const pl = (await post('/playlists', { groupId: 'g1', name: 'Mixed', autoPlay: true, items: [{ clipId: a, enabled: false }, { clipId: b }, { clipId: a }] })).json().id;
      const job = await startExport(pl);
      await endStream();
      await finished(job.jobId);
      expect(playerOf(mock.createdFlows[0]!)).toMatchObject({ source: 'tams+https://gw.test/flows/cam-2' });
    });

    it('fails the job on a pipeline error, tearing the flow down', async () => {
      const pl = await oneCamera([{ clip: 'a' }]);
      const job = await startExport(pl);
      await until(async () => mock.requests.includes('POST /api/flows/flow-1/start') && mock.eventSockets.size > 0);
      mock.sendEvent({ type: 'PipelineError', data: { flow_id: 'flow-1', error: 'no decoder' } });
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: expect.stringContaining('no decoder') });
      expect(mock.requests).toContain('DELETE /api/flows/flow-1');
    });

    it('does not end on another flow\'s end of stream, and keeps progress at or below 0.99 while it renders', async () => {
      const pl = await oneCamera([{ clip: 'a' }]);
      const job = await startExport(pl);
      await until(async () => mock.requests.includes('POST /api/flows/flow-1/start') && mock.eventSockets.size > 0);
      mock.sendPipelineEos('some-other-flow');
      await new Promise((r) => setTimeout(r, 100));
      const mid = await jobState(job.jobId);
      expect(mid.state).toBe('running');
      expect(mid.progress).toBeLessThanOrEqual(0.99);
      mock.sendPipelineEos('flow-1');
      await finished(job.jobId);
      expect((await jobState(job.jobId)).state).toBe('finished');
    });
  });

  describe('choosing the path', () => {
    const run = async (extra: Partial<MockOptions>, entries: object[] = [{ clip: 'a' }]) => {
      mockExtra = extra;
      await setup(true);
      const pl = await oneCamera(entries);
      return startExport(pl);
    };

    it('records the real-time path when the media player has no clips property', async () => {
      const job = await run({ mediaPlayerProperties: ['mode', 'source'] });
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', path: 'realtime' });
    });

    describe('falling back to the real-time export', () => {
      const mixed = async (extra: Partial<MockOptions>) => {
        mockExtra = { mediaPlayerProperties: CLIPS, ...extra };
        await setup(true);
        const { playlist } = await library();
        return startExport(playlist);
      };
      const realTimeRan = async (jobId: string) => {
        await finished(jobId);
        expect(await jobState(jobId)).toMatchObject({ state: 'finished', path: 'realtime' });
        expect(mock.createdFlows).toHaveLength(2);
        expect(playerOf(mock.createdFlows[0]!)).toMatchObject({ pacing: 'offline' });
        expect(playerOf(mock.createdFlows[1]!)).toMatchObject({ group: expect.stringMatching(/^export-/), layout_changes: true });
        expect(playerOf(mock.createdFlows[1]!)).not.toHaveProperty('clips');
        // The failed offline flow is gone, and the real-time run cued the clips.
        expect(mock.requests).toContain('DELETE /api/flows/flow-1');
        expect(mock.commands.some((c) => c['cmd'] === 'cue')).toBe(true);
      };

      it('on an old Strom that refuses the clip source at the start', async () => {
        const job = await mixed({ refuseClipSource: true });
        await realTimeRan(job.jobId);
        expect(mock.requests.filter((r) => r === 'POST /api/flows/flow-1/start')).toHaveLength(1);
      });

      it('on the picture-size refusal after the start', async () => {
        const job = await mixed({ sizeRefusal: true });
        await realTimeRan(job.jobId);
      });

      it('and fails the job when the real-time run is refused as well', async () => {
        const job = await mixed({ refuseClipSource: true, failStart: { error: 'no encoder' } });
        await finished(job.jobId);
        expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: expect.stringContaining('would not start the export') });
        expect(mock.createdFlows).toHaveLength(1);
      });

      it('but not on a pipeline error that is something else', async () => {
        mockExtra = { mediaPlayerProperties: CLIPS };
        await setup(true);
        const { playlist } = await library();
        const job = await startExport(playlist);
        await until(async () => mock.requests.includes('POST /api/flows/flow-1/start') && mock.eventSockets.size > 0);
        mock.sendEvent({ type: 'PipelineError', data: { flow_id: 'flow-1', error: 'no decoder' } });
        await finished(job.jobId);
        expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: expect.stringContaining('no decoder') });
        expect(mock.createdFlows).toHaveLength(1);
      });

      it('but not on any other refusal of the start', async () => {
        const job = await mixed({ failStart: { error: 'no encoder', details: 'encoder missing' } });
        await finished(job.jobId);
        expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: 'Strom would not start the export (500).' });
        expect(mock.createdFlows).toHaveLength(1);
      });
    });

    it('takes the real-time export when the media player has no clips property', async () => {
      const job = await run({ mediaPlayerProperties: ['mode', 'source'] });
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished' });
      expect(playerOf(mock.createdFlows[0]!)).not.toHaveProperty('clips');
    });

    it('takes the real-time export when the definition is a 404 (an older Strom)', async () => {
      const job = await run({});
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished' });
      expect(playerOf(mock.createdFlows[0]!)).toMatchObject({ group: expect.any(String) });
    });

    it('fails the job, creating nothing, when the definition cannot be read', async () => {
      const job = await run({ mediaPlayerStatus: 500 });
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: expect.stringContaining('media player definition answered 500') });
      expect(mock.createdFlows).toHaveLength(0);
    });
  });

  describe('a compact MP4 (#247)', () => {
    const COMPACT = ['container', 'compact_mp4'];
    const recorderOf = (flow: Record<string, any>) => (flow['blocks'] as { block_definition_id: string; properties: Record<string, any> }[]).find((b) => b.block_definition_id === 'builtin.recorder')!.properties;
    const plain = (jobId: string) => ({ container: 'mp4', num_video_tracks: 1, num_audio_tracks: 1, output_dir: `open-replay-exports/${jobId}`, filename_prefix: 'export', max_size_time_secs: 0, max_size_mb: 0, max_duration_mins: 0 });
    const start = async (extra: Partial<MockOptions>) => {
      mockExtra = extra;
      await setup(true);
      return startExport(await oneCamera([{ clip: 'a' }]));
    };

    it.each([
      ['lists it', COMPACT, { compact_mp4: true }],
      ['does not list it', ['container'], {}],
      ['has no recorder definition', undefined, {}],
    ])('sets it on the offline path only when Strom %s', async (_name, recorderProperties, added) => {
      const job = await start({ mediaPlayerProperties: CLIPS, ...(recorderProperties ? { recorderProperties } : {}) });
      await endStream();
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', path: 'offline' });
      expect(recorderOf(mock.createdFlows[0]!)).toStrictEqual({ ...plain(job.jobId), ...added });
    });

    it.each([
      ['no media player definition', {}],
      ['a media player without clips', { mediaPlayerProperties: ['mode', 'source'] }],
    ])('never sets it on the real-time path: %s', async (_name, extra) => {
      const job = await start({ ...extra, recorderProperties: COMPACT });
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', path: 'realtime' });
      expect(recorderOf(mock.createdFlows[0]!)).toStrictEqual(plain(job.jobId));
      expect(mock.requests).not.toContain('GET /api/blocks/builtin.recorder');
    });

    it('never sets it on the real-time path: no event stream', async () => {
      mock = new MockStrom({ timeScale: 0.02, mediaPlayerProperties: CLIPS, recorderProperties: COMPACT });
      mock.addGroup('f1', 'studio-g1');
      const exports = new PlaylistExports(new StromClient({ url: await mock.listen(), key: undefined }));
      const items: RunnerItem[] = [{ entryId: 'e', enabled: true, clipId: 'c', name: 'n', source: 'tams+https://gw.test/flows/cam-1', inT: sec(T0), outT: sec(T0 + 2), speed: 1, audio: true }];
      const job = exports.start({ playlistId: 'p', name: 'Short', items, tams: { authMode: 'static', isOsc: false } });
      await until(async () => ['finished', 'failed'].includes(exports.get(job.jobId)!.state));
      expect(exports.get(job.jobId)).toMatchObject({ state: 'finished', path: 'realtime' });
      expect(recorderOf(mock.createdFlows[0]!)).toStrictEqual(plain(job.jobId));
    });

    it.each([
      ['at the start', { refuseClipSource: true }],
      ['after the start', { sizeRefusal: true }],
    ])('leaves it out of the real-time export that follows an offline refusal %s', async (_name, refusal) => {
      mockExtra = { mediaPlayerProperties: CLIPS, recorderProperties: COMPACT, ...refusal };
      await setup(true);
      const { playlist } = await library();
      const job = await startExport(playlist);
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', path: 'realtime' });
      expect(mock.createdFlows).toHaveLength(2);
      expect(recorderOf(mock.createdFlows[0]!)).toMatchObject({ compact_mp4: true });
      expect(recorderOf(mock.createdFlows[1]!)).toStrictEqual(plain(job.jobId));
    });

    it('fails the job, creating nothing, when the recorder definition cannot be read', async () => {
      const job = await start({ mediaPlayerProperties: CLIPS, recorderStatus: 500 });
      await finished(job.jobId);
      expect(await jobState(job.jobId)).toMatchObject({ state: 'failed', error: expect.stringContaining('recorder definition answered 500') });
      expect(mock.requests).not.toContain('POST /api/flows');
    });
  });

  describe('offlineClips', () => {
    const item = (over: Partial<RunnerItem>): RunnerItem => ({ entryId: 'e', enabled: true, clipId: 'c', name: 'n', source: 's', inT: '10', outT: '20', speed: 1, audio: true, ...over });
    it('leaves audio_tracks out when the entry has no channel list, and sends [] for a silent one', () => {
      expect(JSON.parse(offlineClips([item({}), item({ audio: false, audioChannels: [] }), item({ audioChannels: [1, 3] }), item({ enabled: false })]))).toEqual([
        { source: 's', in: '10', out: '20', speed: 1 }, { source: 's', in: '10', out: '20', speed: 1, audio_tracks: [] }, { source: 's', in: '10', out: '20', speed: 1, audio_tracks: [1, 3] },
      ]);
    });
  });

  describe('a missed end of stream', () => {
    it('fails the job after the playing time plus the grace, and takes the flow down', async () => {
      mock = new MockStrom({ mediaPlayerProperties: CLIPS });
      const url = await mock.listen();
      const listeners = new Set<(e: StromEvent) => void>();
      const events = { subscribe: (l: (e: StromEvent) => void) => { listeners.add(l); return () => listeners.delete(l); } };
      const exports = new PlaylistExports(new StromClient({ url, key: undefined }), { events, graceMs: 60 });
      const items: RunnerItem[] = [{ entryId: 'e', enabled: true, clipId: 'c', name: 'n', source: 'tams+https://gw.test/flows/cam-1', inT: sec(T0), outT: (BigInt(sec(T0)) + 40_000_000n).toString(), speed: 1, audio: true }];
      const job = exports.start({ playlistId: 'p', name: 'Short', items, tams: { authMode: 'static', isOsc: false } });
      expect(job.totalMs).toBe(40);
      await until(async () => exports.get(job.jobId)!.state === 'failed');
      expect(exports.get(job.jobId)).toMatchObject({ state: 'failed', error: 'The export did not finish in time.' });
      expect(mock.requests).toContain('DELETE /api/flows/flow-1');
      expect(listeners.size).toBe(0);
    });
  });
});

describe('the frame rate of an export (#269)', () => {
  const CLIPS = ['mode', 'source', 'clips'];
  type Rate = { numerator: number; denominator?: number };
  /** A camera per entry of `rates`, recorded as Open Live does it: the rate is on the video member flow. `null`: the store has no rate. */
  const cameras = (rates: Record<string, Rate | null>) => async (path: string) => {
    const segments = /^\/flows\/[^/?]+\/segments/.test(path);
    if (segments) return [{ timerange: `[${T0}:0_${T0 + 60}:0)` }];
    const id = path.slice('/flows/'.length);
    const video = id.endsWith('-v');
    const rate = rates[video ? id.slice(0, -2) : id];
    if (rate === undefined) throw new TamsHttpError(404, path);
    return video ? { id, essence_parameters: rate ? { frame_rate: rate } : {} } : { id, flow_collection: [{ id: `${id}-v`, role: 'video' }] };
  };
  const run = async (offline: boolean, rates: Record<string, Rate | null>, entries?: (a: string, b: string) => object[]) => {
    mockExtra = offline ? { mediaPlayerProperties: CLIPS } : {};
    await setup(true, undefined, cameras(rates));
    const { a, b, playlist } = await library();
    const id = entries ? (await post('/playlists', { groupId: 'g1', name: 'Rates', autoPlay: true, items: entries(a, b) })).json().id as string : playlist;
    const job = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(id)}/export`) })).json();
    if (offline) {
      await until(async () => mock.requests.includes('POST /api/flows/flow-1/start') && mock.eventSockets.size > 0);
      mock.sendPipelineEos('flow-1');
    }
    await finished(job.jobId);
    expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', path: offline ? 'offline' : 'realtime' });
    const blocks = mock.createdFlows[0]!['blocks'] as { block_definition_id: string; properties: Record<string, unknown> }[];
    const of = (type: string) => blocks.find((x) => x.block_definition_id === type)!.properties;
    return { player: of('builtin.media_player'), encoder: of('builtin.videoenc') };
  };

  describe.each([['offline', true], ['real-time', false]])('on the %s path', (_name, offline) => {
    it.each<[Rate, string, number]>([
      [{ numerator: 25, denominator: 1 }, '25/1', 8000],
      [{ numerator: 30000, denominator: 1001 }, '30000/1001', 8000],
      [{ numerator: 30 }, '30/1', 8000],
      [{ numerator: 50, denominator: 1 }, '50/1', 12_000],
      [{ numerator: 60000, denominator: 1001 }, '60000/1001', 12_000],
      [{ numerator: 60 }, '60/1', 12_000],
      [{ numerator: 100, denominator: 1 }, '100/1', 20_000],
    ])('exports a %o recording at %s and %d kbit/s', async (rate, expected, bitrate) => {
      const { player, encoder } = await run(offline, { 'cam-1': rate, 'cam-2': rate });
      expect(player['output_framerate']).toBe(expected);
      expect(encoder['bitrate']).toBe(bitrate);
    });

    it('takes the rate of the first enabled entry of a mixed playlist', async () => {
      const { player, encoder } = await run(offline, { 'cam-1': { numerator: 25 }, 'cam-2': { numerator: 50 } }, (a, b) => [{ clipId: a, enabled: false }, { clipId: b }, { clipId: a }]);
      expect(player['output_framerate']).toBe('50/1');
      expect(encoder['bitrate']).toBe(12_000);
    });

    it.each<[string, Record<string, Rate | null>]>([
      ['the flows have none', { 'cam-1': null, 'cam-2': { numerator: 50 } }],
      ['it is not a rate', { 'cam-1': { numerator: 0 }, 'cam-2': { numerator: 50 } }],
    ])('leaves output_framerate out, at 8 Mbit/s, when %s', async (_why, rates) => {
      const { player, encoder } = await run(offline, rates);
      expect(player).not.toHaveProperty('output_framerate');
      expect(encoder['bitrate']).toBe(8000);
    });
  });
});

describe('an export of cameras with different picture sizes (#313)', () => {
  const CLIPS = ['mode', 'source', 'clips'];
  type Size = [number, number] | null;
  const HD: Size = [1920, 1080];
  const SMALL: Size = [1280, 720];
  /** A camera per entry of `sizes`, its size on the video member flow. `null`: the store has no size. A camera left out has no video member to read. */
  const cameras = (sizes: Record<string, Size>) => async (path: string) => {
    if (/^\/flows\/[^/?]+\/segments/.test(path)) return [{ timerange: `[${T0}:0_${T0 + 60}:0)` }];
    const id = path.slice('/flows/'.length);
    if (!id.endsWith('-v')) return { id, flow_collection: [{ id: `${id}-v`, role: 'video' }] };
    const size = sizes[id.slice(0, -2)];
    if (size === undefined) throw new TamsHttpError(404, path);
    return { id, essence_parameters: size ? { frame_width: size[0], frame_height: size[1] } : {} };
  };
  type Block = { id: string; block_definition_id: string; properties: Record<string, unknown> };
  const run = async (sizes: Record<string, Size>, entries?: (a: string, b: string) => object[], extra: Partial<MockOptions> = {}) => {
    mockExtra = { mediaPlayerProperties: CLIPS, ...extra };
    await setup(true, undefined, cameras(sizes));
    const { a, b, playlist } = await library();
    const id = entries ? (await post('/playlists', { groupId: 'g1', name: 'Sizes', autoPlay: true, items: entries(a, b) })).json().id as string : playlist;
    const job = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(id)}/export`) })).json();
    await until(async () => mock.requests.includes('POST /api/flows/flow-1/start') && mock.eventSockets.size > 0);
    // A size refusal arrives on its own; otherwise the render ends.
    if (!extra.sizeRefusal) mock.sendPipelineEos('flow-1');
    await finished(job.jobId);
    return jobState(job.jobId);
  };
  const flowOf = (n = 0) => {
    const flow = mock.createdFlows[n]! as { blocks: Block[]; links: { from: string; to: string }[] };
    const of = (type: string) => flow.blocks.find((x) => x.block_definition_id === type);
    return { ...flow, player: of('builtin.media_player')!.properties, format: of('builtin.videoformat') };
  };
  const expectScaled = (size: string) => {
    const { player, format, links } = flowOf();
    expect(player).toMatchObject({ pacing: 'offline', layout_changes: true });
    expect(format!.properties).toEqual({ resolution: size });
    expect(links).toContainEqual({ from: 'clipx:video_out', to: `${format!.id}:video_in` });
    expect(links).toContainEqual({ from: `${format!.id}:video_out`, to: 'enc_x:video_in' });
    expect(links).not.toContainEqual({ from: 'clipx:video_out', to: 'enc_x:video_in' });
  };
  const expectUnchanged = () => {
    const { player, format, links, blocks } = flowOf();
    expect(player).toMatchObject({ pacing: 'offline' });
    expect(player).not.toHaveProperty('layout_changes');
    expect(format).toBeUndefined();
    expect(blocks.map((x) => x.id)).toEqual(['clipx', 'enc_x', 'aenc_x', 'rec_x']);
    expect(links).toEqual([
      { from: 'clipx:video_out', to: 'enc_x:video_in' },
      { from: 'enc_x:encoded_out', to: 'rec_x:video_in_0' },
      { from: 'clipx:audio_out', to: 'aenc_x:audio_in' },
      { from: 'aenc_x:encoded_out', to: 'rec_x:audio_in_0' },
    ]);
  };

  it.each<[string, Size, Size, string]>([
    ['1920x1080 then 1280x720', HD, SMALL, '1920x1080'],
    ['1280x720 then 1920x1080', SMALL, HD, '1280x720'],
    ['1920x1080 then 4:3', HD, [1440, 1080], '1920x1080'],
    ['two widths of one height', [1440, 1080], HD, '1440x1080'],
  ])('renders %s offline, scaled to the first size', async (_name, first, second, size) => {
    expect(await run({ 'cam-1': first, 'cam-2': second })).toMatchObject({ state: 'finished', path: 'offline' });
    expect(mock.createdFlows).toHaveLength(1);
    expectScaled(size);
  });

  it('takes the size of the first enabled entry, not of a switched-off one before it', async () => {
    expect(await run({ 'cam-1': HD, 'cam-2': SMALL }, (a, b) => [{ clipId: a, enabled: false }, { clipId: b }, { clipId: a }])).toMatchObject({ state: 'finished', path: 'offline' });
    expectScaled('1280x720');
  });

  it('builds the flow as before when all enabled entries are one size', async () => {
    expect(await run({ 'cam-1': HD, 'cam-2': HD })).toMatchObject({ state: 'finished', path: 'offline' });
    expectUnchanged();
  });

  it('does not count the size of a switched-off entry', async () => {
    await run({ 'cam-1': HD, 'cam-2': SMALL }, (a, b) => [{ clipId: a }, { clipId: b, enabled: false }]);
    expectUnchanged();
  });

  it.each<[string, Record<string, Size>]>([
    ['the first camera has no size', { 'cam-1': null, 'cam-2': SMALL }],
    ['the second camera has no size', { 'cam-1': HD, 'cam-2': null }],
    ['a video flow cannot be read', { 'cam-1': HD }],
    ['a size is not a size', { 'cam-1': HD, 'cam-2': [0, 720] }],
  ])('builds the flow as before when %s', async (_why, sizes) => {
    expect(await run(sizes)).toMatchObject({ state: 'finished', path: 'offline' });
    expectUnchanged();
  });

  it('still falls back to real time when a size cannot be read and Strom refuses the sizes', async () => {
    expect(await run({ 'cam-1': HD }, undefined, { sizeRefusal: true })).toMatchObject({ state: 'finished', path: 'realtime' });
    expect(mock.createdFlows).toHaveLength(2);
    expect(flowOf(1).format).toBeUndefined();
  });

  it('is not refused for its sizes by Strom, having layout_changes on', async () => {
    mockExtra = { mediaPlayerProperties: CLIPS, sizeRefusal: true };
    await setup(true, undefined, cameras({ 'cam-1': HD, 'cam-2': SMALL }));
    const { playlist } = await library();
    const job = (await app.inject({ method: 'POST', url: exp(`/playlists/${encodeURIComponent(playlist)}/export`) })).json();
    await until(async () => mock.requests.includes('POST /api/flows/flow-1/start') && mock.eventSockets.size > 0);
    mock.sendPipelineEos('flow-1');
    await finished(job.jobId);
    expect(await jobState(job.jobId)).toMatchObject({ state: 'finished', path: 'offline' });
    expect(mock.createdFlows).toHaveLength(1);
  });
});

describe('recorderHasCompactMp4 (#247)', () => {
  const probe = async (extra: MockOptions) => {
    mock = new MockStrom(extra);
    return recorderHasCompactMp4(new StromClient({ url: await mock.listen(), key: undefined }), 1000);
  };

  it('is true when the definition lists compact_mp4', async () => {
    await expect(probe({ recorderProperties: ['container', 'compact_mp4'] })).resolves.toBe(true);
  });

  it('is false on a list without it and on a 404', async () => {
    await expect(probe({ recorderProperties: ['container'] })).resolves.toBe(false);
    await mock.close();
    await expect(probe({})).resolves.toBe(false);
  });

  it('throws on another status', async () => {
    await expect(probe({ recorderStatus: 500 })).rejects.toThrow('recorder definition answered 500');
  });

  it('throws on a definition with no property list', async () => {
    const strom = { request: async () => ({ ok: true, status: 200, body: { block: { id: 'builtin.recorder' } } }) } as unknown as StromClient;
    await expect(recorderHasCompactMp4(strom, 1000)).rejects.toThrow('lists no properties');
  });

  it('throws when Strom cannot be reached', async () => {
    mock = new MockStrom({});
    const url = await mock.listen();
    await mock.close();
    await expect(recorderHasCompactMp4(new StromClient({ url, key: undefined }), 1000)).rejects.toThrow('reading the recorder definition failed');
  });
});
