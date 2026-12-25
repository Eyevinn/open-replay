import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { CUE_WAIT } from '../lib/replay-link.js';
import { StromClient } from '../lib/strom.js';
import { TamsHttpError, type TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { MockStrom } from './mock-strom.js';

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

const sec = (s: number) => (BigInt(Math.round(s * 1000)) * 1_000_000n).toString();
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
const url = (p: string) => `/api/v1/groups/g1/playback/playlist${p}`;
type Reply = { statusCode: number; json: () => Record<string, any> };
const post = async (path: string, payload: object): Promise<Reply> => (await app.inject({ method: 'POST', url: `/api/v1${path}`, payload })) as unknown as Reply;

let mockUrl = '';
/** Set by a test before `setup`: the mock acts like a Strom without channel selection. */
let refuseAudioTracks = false;

async function setup(withClipPlayer: boolean, features?: string[], tamsGet?: (path: string) => Promise<unknown>, timeScale = 0.02, liveEdge = { liveEdgeWaitMs: 10_000, liveEdgePollMs: 500 }) {
  mock = new MockStrom({ timeScale, refuseAudioTracks, ...(features ? { features } : {}) });
  mock.addGroup('f1', 'studio-g1');
  if (withClipPlayer) {
    mock.addGroup('f1', 'studio-g1-a');
  }
  mockUrl = await mock.listen();
  const strom = new StromClient({ url: mockUrl, key: undefined });
  db = fakeDb();
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent', ...liveEdge }, db, { strom, tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}`, ...(tamsGet ? { get: tamsGet } : {}) } as unknown as TamsClient });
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
  await mock?.close();
});

describe('playing a playlist', () => {
  beforeEach(() => setup(true));

  it('plays the clips from their cameras through the clip player, then finishes', async () => {
    const { playlist } = await library();
    const started = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ running: true, state: 'running', total: 2, playlistId: playlist });
    await until(async () => (await app.inject(url(''))).json().state === 'finished');
    // Without `program` the mixer is not touched: the run is only cued on the player.
    expect(mock.mixerCalls).toEqual([]);
    const cues = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
    expect(cues.map((c) => c['source'])).toEqual(['tams+https://gw.test/flows/cam-1', 'tams+https://gw.test/flows/cam-2']);
    expect(cues[1]).toMatchObject({ in: { t: sec(T0 + 10) }, out: { t: sec(T0 + 16) }, speed: 0.5 });
  });

  it('plays an entry from its own camera, and from the clip\'s camera when it names none; speed is the entry\'s, 1 by default', async () => {
    const { a, b } = await library();
    const pl = (await post('/playlists', { groupId: 'g1', name: 'Angles', autoPlay: true, items: [{ clipId: a, streamId: 'cam-2' }, { clipId: b, streamId: 'cam-1', speed: 0.25 }, { clipId: a }] })).json().id;
    await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: pl } });
    await until(async () => (await app.inject(url(''))).json().state === 'finished');
    const cues = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
    expect(cues.map((c) => c['source'])).toEqual(['tams+https://gw.test/flows/cam-2', 'tams+https://gw.test/flows/cam-1', 'tams+https://gw.test/flows/cam-1']);
    // Strom's first cue takes no speed (play carries it); the queued items do.
    expect(cues.filter((c) => c['cmd'] === 'cue_next').map((c) => c['speed'])).toEqual([0.25, 1]);
  });

  it('plays each entry with its own audio switch (ADR-0018)', async () => {
    const { a, b } = await library();
    const pl = (await post('/playlists', { groupId: 'g1', name: 'Audio', autoPlay: true, items: [{ clipId: a, audio: false }, { clipId: b }, { clipId: a, audio: false }] })).json().id;
    await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: pl } });
    await until(async () => (await app.inject(url(''))).json().state === 'finished');
    await until(async () => mock.audioCommands.length === 4);
    expect(mock.audioCommands.map((c) => c['on'])).toEqual([false, true, false, true]); // the last is the reset when the run ends on a silent entry (#200)
  });

  it('plays an entry\'s on/off alone on a Strom that refuses audio_tracks, and the next entry\'s audio comes back after a clip with audio off (#186)', async () => {
    await app.close();
    await mock.close();
    refuseAudioTracks = true;
    try { await setup(true); } finally { refuseAudioTracks = false; }
    const { a, b } = await library();
    await app.inject({ method: 'PATCH', url: `/api/v1/clips/${b}`, payload: { audio: false } });
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip', payload: { clipId: b } });
    expect(mock.audioAccepted.at(-1)).toEqual({ cmd: 'audio', on: false });
    const pl = (await post('/playlists', { groupId: 'g1', name: 'Chan', autoPlay: true, items: [{ clipId: a, audioChannels: [0, 2] }, { clipId: a, audioChannels: [] }] })).json().id;
    await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: pl } });
    await until(async () => mock.audioAccepted.length === 3);
    expect(mock.audioAccepted.slice(1)).toEqual([{ cmd: 'audio', on: true }, { cmd: 'audio', on: false }]);
    await until(async () => (await app.inject(url(''))).json().state === 'finished');
  });

  it('adds secondsAfter to the last entry\'s out only, 0 by default, and refuses more than 10', async () => {
    const { playlist } = await library();
    const run = async (payload: object) => {
      mock.commands.length = 0;
      const res = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, ...payload } });
      if (res.statusCode === 200) await until(async () => (await app.inject(url(''))).json().state === 'finished');
      return res;
    };
    await run({ secondsAfter: 2 });
    const cues = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
    expect(cues[0]).toMatchObject({ out: { t: sec(T0 + 4) } });
    expect(cues[1]).toMatchObject({ in: { t: sec(T0 + 10) }, out: { t: sec(T0 + 18) } });
    await run({});
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next')[0]).toMatchObject({ out: { t: sec(T0 + 16) } });
    for (const secondsAfter of [-1, 10.5]) expect((await run({ secondsAfter })).statusCode).toBe(400);
  });

  it('leaves out a clip that is gone, and says which', async () => {
    const { a } = await library();
    // A playlist that still names a clip that no longer exists: the cleanup after a delete can lose a race, so the runner must cope.
    const now = new Date().toISOString();
    await (db.docs as unknown as { insert: (d: object) => Promise<unknown> }).insert({
      _id: 'playlist:ghost', type: 'playlist', groupId: 'g1', autoPlay: false, name: 'Ghost', endAction: 'freeze', createdAt: now, updatedAt: now,
      items: [{ clipId: 'clip:gone', speed: 1 }, { clipId: a, speed: 1 }],
    });
    const res = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: 'playlist:ghost' } });
    expect(res.json()).toMatchObject({ running: true, total: 1, skipped: ['clip:gone'] });
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('replaces a playlist that is running on the player: the old run stops and the new one starts from its first clip', async () => {
    const { playlist } = await library();
    await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    const again = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ running: true, state: 'running', index: 0, round: 0 });
    expect((await app.inject({ method: 'DELETE', url: url('') })).json()).toMatchObject({ running: false, state: 'stopped' });
    expect((await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } })).statusCode).toBe(200);
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('answers 404 for a playlist that does not exist and 409 for one with nothing to play', async () => {
    expect((await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: 'playlist:nope' } })).statusCode).toBe(404);
    const empty = (await post('/playlists', { groupId: 'g1', name: 'Empty' })).json().id;
    expect((await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: empty } })).statusCode).toBe(409);
  });

  it('reports nothing running for a player that was never started, and has no second player', async () => {
    expect((await app.inject(url(''))).json()).toEqual({ running: false });
    expect((await app.inject(url('?player=b'))).statusCode).toBe(400);
  });
});

const get = async (path = '') => (await app.inject(url(path))).json();
const state = async () => (await get()).state as string;
const heldAt = (index: number) => until(async () => { const g = await get(); return g.state === 'held' && g.index === index; });
const cuedSources = () => mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next').map((c) => String(c['source']).split('/').pop());

/** A playlist of three clips (4 s, 6 s, 2 s), from cam-1, cam-2 and cam-3. */
async function three(opts: { autoPlay: boolean; endAction?: string }) {
  const clip = async (name: string, streamId: string, from: number, len: number) =>
    (await post('/clips', { groupId: 'g1', name, streamId, inT: sec(T0 + from), outT: sec(T0 + from + len) })).json().id as string;
  const ids = [await clip('A', 'cam-1', 0, 4), await clip('B', 'cam-2', 10, 6), await clip('C', 'cam-3', 20, 2)];
  const res = await post('/playlists', { groupId: 'g1', name: 'Three', autoPlay: opts.autoPlay, endAction: opts.endAction ?? 'freeze', items: ids.map((clipId) => ({ clipId })) });
  return res.json().id as string;
}
const put = (payload: object, q = '') => app.inject({ method: 'PUT', url: url(q), payload });
const act = (what: 'next' | 'pause' | 'resume') => app.inject({ method: 'POST', url: url(`/${what}`) });

describe('start index', () => {
  beforeEach(() => setup(true));

  it('starts at 0 by default and from a middle entry when given, cueing nothing before it', async () => {
    const pl = await three({ autoPlay: true });
    await put({ playlistId: pl });
    expect(cuedSources()[0]).toBe('cam-1');
    await app.inject({ method: 'DELETE', url: url('') });
    mock.commands.length = 0;
    const res = await put({ playlistId: pl, startIndex: 1 });
    expect(res.json()).toMatchObject({ running: true, state: 'running', index: 1, total: 3 });
    await until(async () => (await state()) === 'finished');
    expect(cuedSources()).toEqual(['cam-2', 'cam-3']);
  });

  it('answers 400 and sends nothing to Strom for a negative, non-integer or too large index', async () => {
    const pl = await three({ autoPlay: true });
    for (const startIndex of [-1, 1.5, 3, 99, '1']) {
      expect((await put({ playlistId: pl, startIndex })).statusCode).toBe(400);
    }
    expect(mock.commands).toEqual([]);
    expect((await get()).running).toBe(false);
    expect((await put({ playlistId: pl, startIndex: 2 })).statusCode).toBe(200); // the last entry is in range
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('indexes the stored entries: a gone clip is skipped and the next playable entry starts', async () => {
    const { a, b } = await library();
    const now = new Date().toISOString();
    const insert = (d: object) => (db.docs as unknown as { insert: (d: object) => Promise<unknown> }).insert(d);
    await insert({ _id: 'playlist:g', type: 'playlist', groupId: 'g1', autoPlay: true, name: 'G', endAction: 'freeze', createdAt: now, updatedAt: now, items: [{ clipId: a, speed: 1 }, { clipId: 'clip:gone', speed: 1 }, { clipId: b, speed: 1 }] });
    const res = await put({ playlistId: 'playlist:g', startIndex: 1 });
    expect(res.json()).toMatchObject({ total: 2, index: 1, skipped: ['clip:gone'] });
    expect(cuedSources()).toEqual(['cam-2']);
    await app.inject({ method: 'DELETE', url: url('') });
    // Entry 3 of 3 is range-checked against the stored count (3), not the playable one (2).
    expect((await put({ playlistId: 'playlist:g', startIndex: 3 })).statusCode).toBe(400);
  });
});

describe('auto-play off over HTTP', () => {
  beforeEach(() => setup(true));

  it('reports autoPlay, holds at each Out with running true, and steps with next', async () => {
    const pl = await three({ autoPlay: false });
    const started = await put({ playlistId: pl });
    expect(started.json()).toMatchObject({ running: true, state: 'running', autoPlay: false });
    await heldAt(0);
    expect(await get()).toMatchObject({ running: true, state: 'held', autoPlay: false, index: 0, queued: 0 });
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue', 'play']);

    const next = await act('next');
    expect(next.statusCode).toBe(200);
    expect(next.json()).toMatchObject({ running: true, state: 'running', index: 1 });
    expect(mock.commands.slice(-2)).toMatchObject([{ cmd: 'cue', end_action: 'freeze' }, { cmd: 'play', speed: 1 }]);
    expect((await act('next')).statusCode).toBe(409); // not held now
    await heldAt(1);
    await act('next');
    await heldAt(2);
    expect(mock.commands.some((c) => c['cmd'] === 'cue_next')).toBe(false);
    const last = await act('next'); // freeze: finished
    expect(last.json()).toMatchObject({ running: false, state: 'finished' });
    expect((await act('next')).statusCode).toBe(409);
  });

  it('loops to entry 0 on the last entry, and goes live and finishes for live', async () => {
    const loop = await three({ autoPlay: false, endAction: 'loop' });
    await put({ playlistId: loop, startIndex: 2 });
    await heldAt(2);
    expect((await act('next')).json()).toMatchObject({ state: 'running', index: 0, round: 1 });
    expect(cuedSources().at(-1)).toBe('cam-1');
    await app.inject({ method: 'DELETE', url: url('') });

    const live = await three({ autoPlay: false, endAction: 'live' });
    await put({ playlistId: live, startIndex: 2 });
    await heldAt(2);
    expect((await act('next')).json()).toMatchObject({ running: false, state: 'finished' });
    expect(mock.commands.at(-1)).toMatchObject({ cmd: 'live' });
  });

  it('answers 409 for next, pause and resume when nothing runs, and stops from held', async () => {
    for (const what of ['next', 'pause', 'resume'] as const) expect((await act(what)).statusCode).toBe(409);
    const pl = await three({ autoPlay: false });
    await put({ playlistId: pl });
    await heldAt(0);
    expect((await act('resume')).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: url('') })).json()).toMatchObject({ running: false, state: 'stopped' });
    expect(mock.commands.slice(-3).map((c) => c['cmd'])).toEqual(['clear_queue', 'uncue', 'pause']);
  });

  it('lets a new Play replace a run that is held', async () => {
    const pl = await three({ autoPlay: false });
    await put({ playlistId: pl });
    await heldAt(0);
    expect((await put({ playlistId: pl })).statusCode).toBe(200); // a new Play replaces the held run
    await app.inject({ method: 'DELETE', url: url('') });
  });
});

describe('pause and resume over HTTP', () => {
  beforeEach(() => setup(true));

  it('pauses and resumes, keeping the queue, and answers 409 in the wrong state', async () => {
    const { playlist } = await library(); // A at 1, B at 0.5
    await put({ playlistId: playlist });
    expect((await act('resume')).statusCode).toBe(409); // running, not paused
    const paused = await act('pause');
    expect(paused.json()).toMatchObject({ running: true, state: 'paused' });
    expect(mock.commands.at(-1)).toEqual({ cmd: 'pause' });
    expect(mock.waiting('studio-g1-a')).toBe(1);
    expect((await act('pause')).statusCode).toBe(409);
    await new Promise((r) => setTimeout(r, 150));
    expect(await state()).toBe('paused');

    const resumed = await act('resume');
    expect(resumed.json()).toMatchObject({ running: true, state: 'running' });
    expect(mock.commands.at(-1)).toEqual({ cmd: 'play', speed: 1 });
    await until(async () => (await state()) === 'finished');
    expect((await act('pause')).statusCode).toBe(409);
  });

  it('stops from paused', async () => {
    const { playlist } = await library();
    await put({ playlistId: playlist }, '?player=a');
    expect((await app.inject({ method: 'POST', url: url('/pause?player=a') })).json()).toMatchObject({ state: 'paused' });
    expect((await app.inject({ method: 'DELETE', url: url('?player=a') })).json()).toMatchObject({ running: false, state: 'stopped' });
    expect(mock.commands.slice(-3).map((c) => c['cmd'])).toEqual(['clear_queue', 'uncue', 'pause']);
  });
});

describe('the playhead in GET', () => {
  beforeEach(() => setup(true));
  const whole = (p: Record<string, number>) => Object.values(p).every((v) => Number.isInteger(v) && v >= 0);

  it('is read from Strom: null with nothing running and after a stop, numbers while it plays, paused or held', async () => {
    expect(await get('?player=a')).toEqual({ running: false });
    const pl = await three({ autoPlay: false });
    await put({ playlistId: pl });
    await new Promise((r) => setTimeout(r, 30));
    const playing = (await get()).playhead;
    expect(whole(playing)).toBe(true);
    expect(playing.entryElapsedMs + playing.entryRemainingMs).toBeGreaterThanOrEqual(3999);
    expect(playing.entryElapsedMs + playing.entryRemainingMs).toBeLessThanOrEqual(4001);
    await act('pause');
    const a = (await get()).playhead;
    await new Promise((r) => setTimeout(r, 50));
    expect((await get()).playhead).toEqual(a);
    await act('resume');
    await heldAt(0);
    expect((await get()).playhead).toEqual({ entryElapsedMs: 4000, entryRemainingMs: 0, playlistRemainingMs: 8000 });
    await app.inject({ method: 'DELETE', url: url('') });
    expect(await get()).toMatchObject({ state: 'stopped', playhead: null });
  });

  it('does not count secondsAfter twice when the last entry plays', async () => {
    const { playlist } = await library(false); // A 4 s, B 6 s at 0.5, secondsAfter 2 on B: 16 s
    await put({ playlistId: playlist, secondsAfter: 2 });
    await heldAt(0);
    expect((await get()).playhead).toEqual({ entryElapsedMs: 4000, entryRemainingMs: 0, playlistRemainingMs: 16000 });
    await act('next');
    await act('pause');
    const p = (await get()).playhead;
    expect(p.entryElapsedMs + p.entryRemainingMs).toBeGreaterThanOrEqual(15999);
    expect(p.entryElapsedMs + p.entryRemainingMs).toBeLessThanOrEqual(16001);
    expect(p.playlistRemainingMs).toBe(p.entryRemainingMs); // the countdown does not jump when the last entry starts
    await app.inject({ method: 'DELETE', url: url('') });
  });
});

describe('cueing one clip', () => {
  beforeEach(() => setup(true));
  const clipUrl = (q = '') => `/api/v1/groups/g1/playback/clip${q}`;

  it('cues the clip on the clip player from its own camera and waits on the first frame', async () => {
    const { a } = await library();
    const res = await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a } });
    expect(res.json()).toEqual({ player: 'a', clipId: a, streamId: 'cam-1', playing: false });
    expect(mock.mixerCalls).toEqual([]); // cued only: the mixer is not touched without `program`
    expect(mock.commands).toHaveLength(1);
    expect(mock.commands[0]).toMatchObject({ cmd: 'cue', source: 'tams+https://gw.test/flows/cam-1', in: { t: sec(T0) }, out: { t: sec(T0 + 4) } });
  });

  it('sends the clip\'s own audio switch when it is cued, on by default', async () => {
    const { a, b } = await library();
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a } });
    expect(mock.audioCommands.map((c) => c['on'])).toEqual([true]);
    await app.inject({ method: 'PATCH', url: `/api/v1/clips/${b}`, payload: { audio: false } });
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: b } });
    expect(mock.audioCommands.map((c) => c['on'])).toEqual([true, false]);
  });

  it('takes the speed from the request when sent, else from the clip\'s saved speed, else 1', async () => {
    const { a } = await library();
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, play: true } });
    expect(mock.commands[1]).toMatchObject({ cmd: 'play', speed: 1 }); // Strom's cue takes no speed; play carries it
    mock.commands.length = 0;
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, play: true, speed: 0.25 } });
    expect(mock.commands[1]).toMatchObject({ cmd: 'play', speed: 0.25 });
    // The clip is saved at 50 %: it plays at 50 % when the request carries no speed, and the request's speed (the fader) still wins.
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/clips/${a}`, payload: { speed: 0.5 } })).statusCode).toBe(200);
    mock.commands.length = 0;
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, play: true } });
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue', 'play']);
    expect(mock.commands[1]).toMatchObject({ cmd: 'play', speed: 0.5 });
    mock.commands.length = 0;
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, play: true, speed: 1 } });
    expect(mock.commands[1]).toMatchObject({ cmd: 'play', speed: 1 });
    for (const speed of [0, 1.5, -1]) {
      expect((await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, speed } })).statusCode).toBe(400);
    }
  });

  it('adds secondsAfter to the clip\'s out, 0 by default', async () => {
    const { a } = await library();
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, secondsAfter: 3 } });
    expect(mock.commands[0]).toMatchObject({ out: { t: sec(T0 + 7) } });
    mock.commands.length = 0;
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a } });
    expect(mock.commands[0]).toMatchObject({ out: { t: sec(T0 + 4) } });
    for (const secondsAfter of [-1, 11]) expect((await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, secondsAfter } })).statusCode).toBe(400);
  });

  it('plays from another camera at the same range when asked to check an angle', async () => {
    const { a } = await library();
    const res = await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, streamId: 'cam-3', play: true } });
    expect(res.json()).toMatchObject({ streamId: 'cam-3', playing: true });
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue', 'play']);
    expect(mock.commands[0]).toMatchObject({ source: 'tams+https://gw.test/flows/cam-3', in: { t: sec(T0) }, out: { t: sec(T0 + 4) } });
  });

  it('clears the player; a clip replaces a playlist run, but clearing one that runs is refused', async () => {
    const { a, playlist } = await library();
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a } });
    expect((await app.inject({ method: 'DELETE', url: clipUrl() })).json()).toEqual({ cleared: true });
    expect(mock.commands.slice(-3).map((c) => c['cmd'])).toEqual(['clear_queue', 'uncue', 'pause']);
    await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    // Clearing a player that runs a playlist is refused: stop the run first.
    const busy = await app.inject({ method: 'DELETE', url: clipUrl('?player=a') });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error).toMatch(/playing a playlist/);
    // A new clip replaces the run instead: it stops, and the clip goes in.
    expect((await app.inject({ method: 'PUT', url: clipUrl('?player=a'), payload: { clipId: a } })).statusCode).toBe(200);
    expect((await app.inject(url(''))).json()).toMatchObject({ running: false, state: 'stopped' });
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('answers 404 for a clip that does not exist', async () => {
    expect((await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: 'clip:nope' } })).statusCode).toBe(404);
  });
});

describe("a Strom that cannot switch a clip player's source or queue clips yet", () => {
  it('says which feature is missing instead of sending a command it would refuse', async () => {
    await setup(true, []);
    const { a, playlist } = await library();
    const pl = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    expect(pl.statusCode).toBe(409);
    expect(pl.json().error).toMatch(/cannot queue clips.*source_switch/);
    const clip = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip', payload: { clipId: a } });
    expect(clip.statusCode).toBe(409);
    expect(clip.json().error).toMatch(/cannot switch a clip player's source.*source_switch/);
    expect(mock.commands).toEqual([]);
    await mock.close();
    await setup(true, ['source_switch']); // can switch a source but not queue
    const lib = await library();
    expect((await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip', payload: { clipId: lib.a } })).statusCode).toBe(200);
    const queue = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: lib.playlist } });
    expect(queue.statusCode).toBe(409);
    expect(queue.json().error).toMatch(/cannot queue clips.*cue_next/);
  });
});

describe('a replay flow without clip players (what Strom flows are built with today)', () => {
  beforeEach(() => setup(false));

  it('says so instead of failing in Strom', async () => {
    const { playlist } = await library();
    const res = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/no clip player A/);
    expect(mock.commands).toEqual([]);
  });
});

describe('a group with no running replay', () => {
  it('says to start it first', async () => {
    mock = new MockStrom();
    const strom = new StromClient({ url: await mock.listen(), key: undefined });
    app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, fakeDb(), { strom, tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient });
    const { playlist } = await library();
    const res = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/no running replay/);
  });
});

describe('play with program: the player goes on air by a cut', () => {
  beforeEach(() => setup(true));

  it('cuts clip player A to program', async () => {
    const { playlist } = await library();
    const status = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    const a = status.clipPlayers.find((p: { player: string }) => p.player === 'a').index as number;
    mock.mixerCalls.length = 0;
    const res = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, program: true } });
    expect(res.statusCode).toBe(200);
    // The mock has one camera per group: group a's clip player is the switcher's input 2N = 2, and it is the group-local input `a` (= N = 1).
    expect(a).toBe(1);
    expect(mock.mixerCalls).toEqual(['program 2']);
    expect(mock.swPatches).toEqual([{ program: 2 }]);
    await app.inject({ method: 'DELETE', url: url('') });
  });
});

describe('a playlist run keeps the cameras live', () => {
  beforeEach(() => setup(true));

  it('lets the cameras go to live instead of following the clip player', async () => {
    const { playlist } = await library();
    const res = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, program: true } });
    expect(res.statusCode).toBe(200);
    expect(mock.commands.some((c) => c['cmd'] === 'follow')).toBe(false);
    expect(mock.commands.slice(-2)).toEqual([{ cmd: 'unfollow' }, { cmd: 'live' }]);
    await app.inject({ method: 'DELETE', url: url('') });
  });
});

describe('cue a clip with program: the player goes on air held on the first frame', () => {
  beforeEach(() => setup(true));

  it('cuts clip player A to program', async () => {
    const { a: clipId } = await library();
    const status = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    const a = status.clipPlayers.find((p: { player: string }) => p.player === 'a').index as number;
    mock.mixerCalls.length = 0;
    const res = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload: { clipId, program: true } });
    expect(res.statusCode).toBe(200);
    // The mock has one camera per group: group a's clip player is the switcher's input 2N = 2, and it is the group-local input `a` (= N = 1).
    expect(a).toBe(1);
    expect(mock.mixerCalls).toEqual(['program 2']);
    expect(mock.swPatches).toEqual([{ program: 2 }]);
    expect(mock.commands.some((c) => c['cmd'] === 'play')).toBe(false);
  });

  it('changes the angle of a playing clip where it is, and keeps it playing', async () => {
    const { a: clipId } = await library();
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    await put({ clipId, program: true, play: true });
    mock.commands.length = 0;
    const res = await put({ clipId, program: true, streamId: 'cam-2', keepPosition: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().playing).toBe(true);
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['source', 'follow']);
    expect(mock.commands[0]).toMatchObject({ source: 'tams+https://gw.test/flows/cam-2' });
  });

  it('knows the clip it holds even when a later command has replaced its reference (Play after the clip ended)', async () => {
    const { a: clipId } = await library();
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    await put({ clipId, program: true, play: true });
    // The page's own Play carries a reference of its own, and Strom then reports that as the clip it holds.
    const cue = mock.commands.find((c) => c['cmd'] === 'cue')!;
    await fetch(`${mockUrl}/api/replay/f1/studio-g1-a/command`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...cue, client_ref: 'ui-1' }) });
    mock.commands.length = 0;
    const res = await put({ clipId, program: true, streamId: 'cam-2', keepPosition: true });
    expect(res.statusCode).toBe(200);
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['source', 'follow']); // switched where it stands: no new cue, so no restart
  });

  // A camera click on PRV while a playlist runs on the player: the angle changes where the player stands and the run is released (not
  // stopped: `stop` drops the cue and pauses, and the clip would then be cued again from its in point, paused).
  it('another angle while a playlist plays: the picture changes in place, still playing, and the run is released', async () => {
    await mock.close();
    await setup(true, undefined, undefined, 1); // clip time at real time, so the entry is still playing when the angle changes
    const { a, playlist } = await library();
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    expect((await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, program: true } })).json().running).toBe(true);
    mock.commands.length = 0;
    const res = await put({ clipId: a, program: true, streamId: 'cam-2', keepPosition: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().playing).toBe(true);
    const cmds = mock.commands.map((c) => c['cmd']);
    expect(cmds).toContain('source');
    expect(cmds).toContain('clear_queue'); // no later entry takes the player over
    for (const dropped of ['cue', 'uncue', 'pause', 'live']) expect(cmds).not.toContain(dropped);
    expect(mock.commands.find((c) => c['cmd'] === 'source')).toMatchObject({ source: 'tams+https://gw.test/flows/cam-2' });
    expect((await app.inject(url(''))).json()).toMatchObject({ running: false, state: 'stopped' });
  });

  it('another angle while a playlist is paused: the picture changes in place, stays paused, and the run is released', async () => {
    await mock.close();
    await setup(true, undefined, undefined, 1);
    const { a, playlist } = await library();
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, program: true } });
    expect((await app.inject({ method: 'POST', url: url('/pause') })).statusCode).toBe(200);
    mock.commands.length = 0;
    const res = await put({ clipId: a, program: true, streamId: 'cam-2', keepPosition: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().playing).toBe(false);
    const cmds = mock.commands.map((c) => c['cmd']);
    expect(cmds).toContain('source');
    for (const dropped of ['cue', 'uncue', 'pause', 'play', 'live']) expect(cmds).not.toContain(dropped);
    expect((await app.inject(url(''))).json()).toMatchObject({ running: false, state: 'stopped' });
  });

  it('a clip that is not the one the player holds still replaces a running playlist (stop, then cue)', async () => {
    await mock.close();
    await setup(true, undefined, undefined, 1);
    const { a, b, playlist } = await library();
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, program: true } }); // plays A
    mock.commands.length = 0;
    expect((await put({ clipId: b, program: true, keepPosition: true })).statusCode).toBe(200);
    const cmds = mock.commands.map((c) => c['cmd']);
    expect(cmds.slice(0, 3)).toEqual(['clear_queue', 'uncue', 'pause']); // the old behaviour: the run stops, the player is cleared
    expect(cmds).toContain('cue');
    expect(a).not.toBe(b);
    expect((await app.inject(url(''))).json()).toMatchObject({ running: false, state: 'stopped' });
  });

  it('cues the clip with the end action it is given, and holds the last frame by default', async () => {
    const { a: clipId } = await library();
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    await put({ clipId, program: true });
    expect(mock.commands.find((c) => c['cmd'] === 'cue')).toMatchObject({ end_action: 'freeze' });
    mock.commands.length = 0;
    await put({ clipId, program: true, endAction: 'loop' });
    expect(mock.commands.find((c) => c['cmd'] === 'cue')).toMatchObject({ end_action: 'loop' });
  });

  it('ends a clip cued with no endAction as the replay set\'s "At clip end" says, on either screen; one that is sent wins (#278)', async () => {
    await (db.docs as any).insert({ _id: 'g1', type: 'replay-set', onAir: 'a' });
    const { a: clipId } = await library();
    await app.inject({ method: 'PUT', url: '/api/v1/replay-sets/g1/clip-end-action', payload: { endAction: 'loop' } });
    const cued = async (groupId: string, extra: Record<string, unknown> = {}) => {
      mock.commands.length = 0;
      expect((await app.inject({ method: 'PUT', url: `/api/v1/groups/${groupId}/playback/clip?player=a`, payload: { clipId, ...extra } })).statusCode).toBe(200);
      return mock.commands.find((c) => c['cmd'] === 'cue')!['end_action'];
    };
    mock.addGroup('f1', 'studio-g1-prv');
    mock.addGroup('f1', 'studio-g1-prv-a');
    expect(await cued('g1')).toBe('loop');
    expect(await cued('g1-prv')).toBe('loop');
    expect(await cued('g1', { endAction: 'freeze' })).toBe('freeze');
    expect(await cued('g1', { endAction: 'live' })).toBe('live');
  });

  it('runs a clip past its Out by the seconds after it is given', async () => {
    const { a: clipId } = await library();
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    await put({ clipId, program: true });
    const plain = BigInt(((mock.commands.find((c) => c['cmd'] === 'cue') as { out: { t: string } }).out.t));
    mock.commands.length = 0;
    await put({ clipId, program: true, secondsAfter: 2 });
    const later = BigInt(((mock.commands.find((c) => c['cmd'] === 'cue') as { out: { t: string } }).out.t));
    expect(later - plain).toBe(2_000_000_000n);
  });

  it('bridges an angle change with a cut to that camera, so the picture does not freeze, and returns to the clip player', async () => {
    const { a: clipId } = await library();
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    await put({ clipId, program: true, play: true });
    const status = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    const clipInput = status.clipPlayers.find((p: { player: string }) => p.player === 'a').index as number;
    const cam2 = status.cameras.find((c: { flowId: string | null }) => c.flowId === 'cam-flow-1').index as number;
    mock.commands.length = 0;
    mock.mixerCalls.length = 0;
    mock.pendingStates = 2; // the new source is not in yet when it is switched to
    const res = await put({ clipId, program: true, streamId: 'cam-flow-1', keepPosition: true });
    expect(res.statusCode).toBe(200);
    // Camera 0 of group a is input 0; its clip player is input 2: the bridge is two plain cuts of `program`.
    expect([cam2, clipInput]).toEqual([0, 1]);
    expect(mock.mixerCalls).toEqual(['program 0', 'program 2']);
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['source', 'follow']); // the cameras keep following the clip: the bridge sends no unfollow
  });

  it('plays a new clip only once its source has been switched to, so it starts on its first frame', async () => {
    const { a: clipId } = await library();
    mock.pendingStates = 3; // Strom is still fetching the new source for three state reads
    const res = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload: { clipId, program: true, play: true } });
    expect(res.statusCode).toBe(200);
    expect(mock.pendingAtPlay).toBe(0);
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue', 'follow', 'play']);
  });

  describe('the cut waits for the clip\'s first frame (#195)', () => {
    const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
    const wait = { ...CUE_WAIT };
    beforeEach(() => { CUE_WAIT.timeoutMs = 600; CUE_WAIT.pollMs = 10; });
    afterEach(() => Object.assign(CUE_WAIT, wait));

    it('cuts only after the switch is done, even when the first read shows none pending', async () => {
      const { a: clipId } = await library();
      mock.stateScript = [{ pending: false, stale: true }, { pending: true, stale: true }, { pending: true, stale: true }, { pending: false, stale: false }];
      const res = await put({ clipId, program: true, play: true });
      expect(res.statusCode).toBe(200);
      expect(res.json().warning).toBeUndefined();
      expect(mock.stateScript).toEqual([]);
      expect(mock.stateReadsAtCut[0]).toBeGreaterThanOrEqual(4); // after the fourth read, the one that was ready
      expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue', 'follow', 'play']);
    });

    it('does not cut when the first frame never comes: a warning, the program input unchanged', async () => {
      const { a: clipId } = await library();
      mock.onAirNever = true;
      const res = await put({ clipId, program: true });
      expect(res.statusCode).toBe(200);
      expect(res.json().warning).toMatch(/^The clip is cued, but it could not be cut to the screen: /);
      expect(mock.mixerCalls).toEqual([]);
      expect(mock.sw.program).toBe(0);
      expect(mock.commands.some((c) => c['cmd'] === 'follow')).toBe(false);
    });

    it('cuts and plays in the normal case', async () => {
      const { a: clipId } = await library();
      const res = await put({ clipId, program: true, play: true });
      expect(res.statusCode).toBe(200);
      expect(res.json().warning).toBeUndefined();
      expect(mock.mixerCalls).toEqual(['program 2']);
      expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue', 'follow', 'play']);
    });

    it('waits for on_air on a cue that switches nothing (pending_source never set)', async () => {
      const { a: clipId } = await library();
      mock.onAirStaleReads = 4; // the old live picture holds until the frame is decoded
      const res = await put({ clipId, program: true, play: true });
      expect(res.statusCode).toBe(200);
      expect(res.json().warning).toBeUndefined();
      expect(mock.onAirStaleReads).toBe(0);
      expect(mock.stateReadsAtCut[0]).toBeGreaterThanOrEqual(5);
      expect(mock.mixerCalls).toEqual(['program 2']);
    });
  });

  it('makes the cameras follow a clip on program', async () => {
    const { a: clipId } = await library();
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload: { clipId, program: true } });
    // The clip is only cued: the strip stays live until it plays (Strom's live_while_held).
    expect(mock.commands).toContainEqual({ cmd: 'follow', group: 'studio-g1-a', live_while_held: true });
    const status = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    const a = status.clipPlayers.find((p: { player: string }) => p.player === 'a').index as number;
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 0 } });
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: a } });
    expect(mock.commands).toContainEqual({ cmd: 'follow', group: 'studio-g1-a' });
    const cut = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 0 } });
    expect(cut.statusCode).toBe(200);
    expect(mock.commands.at(-1)).toEqual({ cmd: 'unfollow' });
  });

  it('does not touch the cameras\' follow when the clip is only cued', async () => {
    const { a: clipId } = await library();
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload: { clipId } });
    expect(mock.commands.some((c) => c['cmd'] === 'follow' || c['cmd'] === 'unfollow')).toBe(false);
  });
});

describe('the PRV screen is the other group of the one flow (ADR-0019)', () => {
  beforeEach(async () => {
    await setup(true);
    for (const g of ['studio-g1-prv', 'studio-g1-prv-a']) mock.addGroup('f1', g);
  });
  const prvClip = (q = '') => `/api/v1/groups/g1-prv/playback/clip${q}`;

  it('is found by the group id with the suffix, and cues on its own clip players without touching PGM', async () => {
    const { a } = await library();
    const res = await app.inject({ method: 'PUT', url: prvClip('?player=a'), payload: { clipId: a, program: true } });
    expect(res.statusCode).toBe(200);
    expect(mock.playingRef('studio-g1-prv-a')).toBe(`clip-${a}`);
    expect(mock.playingRef('studio-g1-a')).toBeNull();
    // PRV is group b while a is on air: its clip player is input 2N+1 = 3 and it goes on the PREVIEW bus; program is not touched.
    expect(mock.mixerCalls).toEqual(['preview 3']);
  });

  it('runs a playlist on PRV and on PGM at the same time, each on its own player', async () => {
    const { playlist } = await library();
    const prv = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1-prv/playback/playlist?player=a', payload: { playlistId: playlist } });
    expect(prv.statusCode).toBe(200);
    expect((await app.inject('/api/v1/groups/g1/playback/playlist?player=a')).json().running).toBe(false);
    const pgm = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    expect(pgm.statusCode).toBe(200);
    expect((await app.inject('/api/v1/groups/g1-prv/playback/playlist?player=a')).json().running).toBe(true);
    await app.inject({ method: 'DELETE', url: '/api/v1/groups/g1-prv/playback/playlist?player=a' });
    expect((await app.inject('/api/v1/groups/g1/playback/playlist?player=a')).json().running).toBe(true);
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('maps the screens to the groups by `onAir`: after a Take the PGM screen plays on group b and PRV on group a', async () => {
    await (db.docs as any).insert({ _id: 'g1', type: 'replay-set', onAir: 'b' });
    // A Take swapped the buses: program is group b's camera (input 1), preview group a's (input 0).
    mock.sw.program = 1;
    mock.sw.preview = 0;
    const { a, playlist } = await library();
    const pgm = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload: { clipId: a, program: true } });
    expect(pgm.statusCode).toBe(200);
    expect(mock.playingRef('studio-g1-prv-a')).toBe(`clip-${a}`);
    expect(mock.playingRef('studio-g1-a')).toBeNull();
    // The PGM screen is group b now: its clip player (input 3) went on `program` of the one switcher.
    expect(mock.mixerCalls).toEqual(['program 3']);
    // A playlist run on the PRV screen belongs to group a; asking the PGM screen about it finds nothing.
    const prv = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1-prv/playback/playlist?player=a', payload: { playlistId: playlist } });
    expect(prv.statusCode).toBe(200);
    expect((await app.inject('/api/v1/groups/g1/playback/playlist?player=a')).json().running).toBe(false);
    expect((await app.inject('/api/v1/groups/g1-prv/playback/playlist?player=a')).json().running).toBe(true);
    await app.inject({ method: 'DELETE', url: '/api/v1/groups/g1-prv/playback/playlist?player=a' });
  });

  it('keeps a runner on its group through a Take: its screen changes, it does not', async () => {
    const { playlist } = await library();
    await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    expect((await app.inject('/api/v1/groups/g1/playback/playlist?player=a')).json().running).toBe(true);
    await (db.docs as any).insert({ _id: 'g1', type: 'replay-set', onAir: 'b' });
    expect((await app.inject('/api/v1/groups/g1/playback/playlist?player=a')).json().running).toBe(false);
    expect((await app.inject('/api/v1/groups/g1-prv/playback/playlist?player=a')).json().running).toBe(true);
    await app.inject({ method: 'DELETE', url: '/api/v1/groups/g1-prv/playback/playlist?player=a' });
  });

  // ADR-0021, #322: PRV's cameras (group b) follow the clip's cursor, so clearing the clip has to send them live before the cut to a camera.
  const toPrvCameras = () => mock.commandTargets.filter((c) => c.startsWith('studio-g1-prv ')).map((c) => c.split(' ')[1]);

  it.each([
    ['cued', false],
    ['playing', true],
  ])('sends the PRV cameras live when an imported clip %s on PRV is cleared, and leaves the clip as it was', async (_name, play) => {
    const clip = { _id: 'clip:imported', type: 'clip', groupId: 'g1', number: 9, name: 'Sting', streamId: 'file-9', inT: sec(T0), outT: sec(T0 + 4), imported: true };
    await (db.docs as any).insert({ ...clip });
    expect((await app.inject({ method: 'PUT', url: prvClip(), payload: { clipId: clip._id, program: true, play } })).statusCode).toBe(200);
    const before = await (db.docs as any).get(clip._id);
    mock.commandTargets.length = 0;
    expect((await app.inject({ method: 'DELETE', url: prvClip() })).statusCode).toBe(200);
    expect(toPrvCameras()).toEqual(['unfollow', 'live']);
    expect(mock.commandTargets.filter((c) => c.startsWith('studio-g1 '))).toEqual([]); // PGM's cameras are not touched
    expect((await app.inject({ method: 'PUT', url: '/api/v1/groups/g1-prv/playback/program', payload: { source: 0 } })).statusCode).toBe(200);
    expect(mock.mixerCalls.at(-1)).toBe('preview 1');
    expect(toPrvCameras()).not.toContain('follow');
    expect(await (db.docs as any).get(clip._id)).toEqual(before);
  });

  it('leaves the cameras alone when the cleared clip is not on the screen\'s bus', async () => {
    const { a } = await library();
    await app.inject({ method: 'PUT', url: prvClip(), payload: { clipId: a } }); // cued only: PRV stays on its camera
    mock.commandTargets.length = 0;
    expect((await app.inject({ method: 'DELETE', url: prvClip() })).statusCode).toBe(200);
    expect(toPrvCameras()).toEqual([]);
  });

  it('answers 409 for a replay with no PRV flow, and does not fall back to PGM', async () => {
    const { a } = await library();
    const res = await app.inject({ method: 'PUT', url: '/api/v1/groups/g2-prv/playback/clip?player=a', payload: { clipId: a } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/no running replay/);
  });
});

/** A fake store: each stream holds [from, to] seconds after T0. A stream not listed answers 404; `broken` ones throw `err`. */
function fakeTams(streams: Record<string, [number, number]>, opts: { broken?: Record<string, Error>; empty?: string[]; grow?: Record<string, number> } = {}) {
  const reads: string[] = [];
  const endReads: Record<string, number> = {};
  const get = async (path: string): Promise<unknown> => {
    reads.push(path);
    const m = /^\/flows\/([^/?]+)(\/segments)?/.exec(path)!;
    const id = m[1]!;
    const bad = opts.broken?.[id];
    if (bad) throw bad;
    const range = streams[id];
    if (!range) throw new TamsHttpError(404, path);
    if (!m[2]) return { id, label: `Camera ${id}` };
    if (opts.empty?.includes(id)) return [];
    const [from, base] = range;
    // `grow`: the stream's end moves this many seconds on each read of it.
    const to = base + (opts.grow?.[id] ?? 0) * (endReads[id] ?? 0);
    if (path.includes('reverse_order')) endReads[id] = (endReads[id] ?? 0) + 1;
    const at = path.includes('reverse_order') ? [T0 + to - 1, T0 + to] : [T0 + from, T0 + from + 1];
    const ts = (v: number) => `${Math.floor(v)}:${Math.round((v - Math.floor(v)) * 1e9)}`;
    return [{ timerange: `[${ts(at[0]!)}_${ts(at[1]!)})` }];
  };
  return { get, reads };
}
const clipPut = (payload: object) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload });
const mkClip = async (name: string, streamId: string, from: number, len: number) =>
  (await post('/clips', { groupId: 'g1', name, streamId, inT: sec(T0 + from), outT: sec(T0 + from + len) })).json().id as string;
const mkPlaylist = async (items: object[]) => (await post('/playlists', { groupId: 'g1', name: 'P', autoPlay: true, items })).json().id as string;
const cmds = () => mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next' || c['cmd'] === 'play');

describe('checking the stream and range before cueing', () => {
  it('refuses a playlist whose clip is on a stream the store does not have, and sends Strom nothing', async () => {
    const tams = fakeTams({ 'cam-1': [0, 100] });
    await setup(true, undefined, tams.get);
    const a = await mkClip('Goal', 'cam-1', 0, 4);
    const b = await mkClip('Foul', 'cam-9', 10, 6);
    const res = await put({ playlistId: await mkPlaylist([{ clipId: a }, { clipId: b }]) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/"Foul".*cam-9.*no longer exists/);
    expect(mock.commands).toEqual([]);
  });

  it('treats a stream with no segments as no footage, and names its label when it can be read', async () => {
    const tams = fakeTams({ 'cam-1': [0, 100] }, { empty: ['cam-1'] });
    await setup(true, undefined, tams.get);
    const a = await mkClip('Goal', 'cam-1', 0, 4);
    const res = await put({ playlistId: await mkPlaylist([{ clipId: a }]) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/"Goal".*"Camera cam-1".*no footage/);
    expect(mock.commands).toEqual([]);
  });

  it('refuses a clip outside its stream\'s range on both PUTs, and sends Strom nothing', async () => {
    const tams = fakeTams({ 'cam-1': [0, 100] });
    await setup(true, undefined, tams.get);
    const early = await mkClip('Early', 'cam-1', -5, 4);
    const late = await mkClip('Late', 'cam-1', 98, 14);
    const ok = await mkClip('Fine', 'cam-1', 96, 4);
    for (const bad of [early, late]) {
      const pl = await put({ playlistId: await mkPlaylist([{ clipId: ok }, { clipId: bad }]) });
      expect(pl.statusCode).toBe(409);
      expect(pl.json().error).toMatch(/outside what source/);
      const one = await clipPut({ clipId: bad });
      expect(one.statusCode).toBe(409);
      expect(one.json().error).toMatch(/outside what source/);
    }
    expect(mock.commands).toEqual([]);
    // Exactly at the edge is fine, and a clip PUT with a missing stream is refused too.
    expect((await clipPut({ clipId: ok })).statusCode).toBe(200);
    expect((await clipPut({ clipId: ok, streamId: 'cam-9' })).statusCode).toBe(409);
  });

  it('checks against the clip\'s own out, not the one extended by secondsAfter', async () => {
    const tams = fakeTams({ 'cam-1': [0, 100] });
    await setup(true, undefined, tams.get);
    const edge = await mkClip('Edge', 'cam-1', 96, 4);
    expect((await clipPut({ clipId: edge, secondsAfter: 5 })).statusCode).toBe(200);
    const res = await put({ playlistId: await mkPlaylist([{ clipId: edge }]), secondsAfter: 5 });
    expect(res.statusCode).toBe(200);
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('checks a playlist item on its own streamId, and reads each stream once', async () => {
    const tams = fakeTams({ 'cam-1': [0, 100], 'cam-2': [200, 300] });
    await setup(true, undefined, tams.get);
    const a = await mkClip('Goal', 'cam-1', 0, 4);
    const b = await mkClip('Foul', 'cam-1', 10, 4);
    // cam-1 holds both clips, but cam-2 does not hold the range of the second.
    const res = await put({ playlistId: await mkPlaylist([{ clipId: a }, { clipId: b, streamId: 'cam-2' }, { clipId: a }]) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/"Foul".*cam-2/);
    expect(tams.reads.filter((p) => p.startsWith('/flows/cam-1/segments'))).toHaveLength(2);
    expect(mock.commands).toEqual([]);
  });

  it('goes on as before when the store cannot be read (token, network, 5xx), on both PUTs', async () => {
    const boom = { 'cam-1': new Error('token service answered 500') };
    await setup(true, undefined, fakeTams({ 'cam-1': [0, 1] }, { broken: boom }).get);
    const a = await mkClip('Goal', 'cam-1', 0, 4);
    expect((await clipPut({ clipId: a })).statusCode).toBe(200);
    expect((await put({ playlistId: await mkPlaylist([{ clipId: a }]) })).statusCode).toBe(200);
    expect(cmds().length).toBeGreaterThan(0);
    await app.inject({ method: 'DELETE', url: url('') });
    await mock.close();
    await setup(true, undefined, fakeTams({ 'cam-1': [0, 1] }, { broken: { 'cam-1': new TamsHttpError(503, '/flows/cam-1') } }).get);
    const b = await mkClip('Goal', 'cam-1', 0, 4);
    expect((await clipPut({ clipId: b })).statusCode).toBe(200);
  });
});

describe('a clip at the live edge', () => {
  const fast = { liveEdgeWaitMs: 400, liveEdgePollMs: 20 };

  it('waits for footage still being written, then plays', async () => {
    // The end starts at 100 s and moves 0.1 s per read; the clip ends at 100.2 s.
    const tams = fakeTams({ 'cam-1': [0, 100] }, { grow: { 'cam-1': 0.1 } });
    await setup(true, undefined, tams.get, 0.02, fast);
    const clip = await mkClip('Fresh', 'cam-1', 99, 1.2);
    const res = await clipPut({ clipId: clip });
    expect(res.statusCode).toBe(200);
    expect(cmds().length).toBeGreaterThan(0);
  });

  it('refuses at once a clip whose out point is more than the wait past the end', async () => {
    const tams = fakeTams({ 'cam-1': [0, 100] }, { grow: { 'cam-1': 1 } });
    await setup(true, undefined, tams.get, 0.02, { liveEdgeWaitMs: 10_000, liveEdgePollMs: 500 });
    const clip = await mkClip('Far', 'cam-1', 98, 20);
    const t0 = Date.now();
    const res = await clipPut({ clipId: clip });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/outside what source/);
    expect(tams.reads.filter((p) => p.includes('reverse_order'))).toHaveLength(1);
    expect(mock.commands).toEqual([]);
  });

  it('refuses at once a clip whose in point is before the start, even with its out point just past the end', async () => {
    const tams = fakeTams({ 'cam-1': [0, 100] }, { grow: { 'cam-1': 1 } });
    await setup(true, undefined, tams.get, 0.02, { liveEdgeWaitMs: 10_000, liveEdgePollMs: 500 });
    const clip = await mkClip('Old', 'cam-1', -2, 104);
    const t0 = Date.now();
    const res = await clipPut({ clipId: clip });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/outside what source/);
    expect(mock.commands).toEqual([]);
  });

  it('refuses after the wait, with the same message, when the end does not move; on both PUTs', async () => {
    const tams = fakeTams({ 'cam-1': [0, 100] });
    await setup(true, undefined, tams.get, 0.02, fast);
    const ok = await mkClip('Fine', 'cam-1', 96, 4);
    const late = await mkClip('Late', 'cam-1', 99, 1.2);
    const t0 = Date.now();
    const one = await clipPut({ clipId: late });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(350);
    expect(one.statusCode).toBe(409);
    expect(one.json().error).toMatch(/Clip "Late" cannot play: its range is outside what source "Camera cam-1" \(cam-1\) holds/);
    const pl = await put({ playlistId: await mkPlaylist([{ clipId: ok }, { clipId: late }]) });
    expect(pl.statusCode).toBe(409);
    expect(pl.json().error).toMatch(/outside what source/);
    expect(mock.commands).toEqual([]);
  });
});

describe('a failed cut after a cue', () => {
  beforeEach(() => setup(true));
  it('answers 200 with the cue and a warning, not a 502', async () => {
    const { a: clipId } = await library();
    mock.failSw = { status: 500 };
    const res = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload: { clipId, program: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ clipId, playing: false });
    expect(res.json().warning).toMatch(/cued, but .* could not be cut/);
    expect(mock.playingRef('studio-g1-a')).toBe(`clip-${clipId}`);
  });
});

describe('a running playlist takes edits through the library routes (#95)', () => {
  beforeEach(() => setup(true, undefined, undefined, 0.15));

  const patch = (path: string, payload: object) => app.inject({ method: 'PATCH', url: `/api/v1${path}`, payload });
  const status = async () => (await app.inject(url(''))).json();
  const entriesOf = async (pl: string) => ((await app.inject(`/api/v1/playlists/${pl}`)).json().items as { entryId: string; clipId: string }[]);
  /** The queue commands since the last clear_queue, as the entry's clip name by its range start. */
  const startsAfterClear = () => {
    const at = mock.commands.map((c) => c['cmd']).lastIndexOf('clear_queue');
    return mock.commands.slice(at + 1).filter((c) => c['cmd'] === 'cue_next').map((c) => Number(BigInt((c['in'] as { t: string }).t) / 1_000_000_000n) - T0);
  };
  /** The entries Strom started, in order, by the entryId in each item's client_ref. */
  const playedEntries = () => mock.happened.filter((h) => h.startsWith('item_started:')).map((h) => h.replace(/^item_started:[a-z0-9]+-\d+-/, ''));
  const four = async () => {
    const ids = [await mkClip('A', 'cam-1', 0, 4), await mkClip('B', 'cam-1', 10, 4), await mkClip('C', 'cam-1', 20, 4), await mkClip('D', 'cam-1', 30, 4)];
    return { ids, pl: await mkPlaylist(ids.map((clipId) => ({ clipId }))) };
  };

  it('a reorder saved while it plays keeps the playing entry, clears and rebuilds the queue, and the state follows (points 4, 6, 7, 14)', async () => {
    const { ids, pl } = await four();
    const before = await entriesOf(pl);
    await put({ playlistId: pl });
    expect(await status()).toMatchObject({ state: 'running', entryId: before[0]!.entryId, index: 0, total: 4 });
    const res = await patch(`/playlists/${pl}`, { items: [before[3]!, before[0]!, before[2]!, before[1]!] });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.map((i: { entryId: string }) => i.entryId)).toEqual([3, 0, 2, 1].map((n) => before[n]!.entryId)); // ids kept
    expect(await status()).toMatchObject({ entryId: before[0]!.entryId, index: 1, total: 4, queued: 2 });
    expect(startsAfterClear()).toEqual([20, 10]);
    await until(async () => (await status()).state === 'finished');
    expect(playedEntries()).toEqual([before[0]!.entryId, before[2]!.entryId, before[1]!.entryId]); // D, above the playing entry, is passed
    expect(ids).toHaveLength(4);
  });

  it('answers 409 and changes nothing when a save drops the playing entry (point 5)', async () => {
    const { pl } = await four();
    const items = await entriesOf(pl);
    await put({ playlistId: pl });
    const sent = mock.commands.length;
    const res = await patch(`/playlists/${pl}`, { items: items.slice(1), name: 'Renamed' });
    expect(res.statusCode).toBe(409);
    expect((await app.inject(`/api/v1/playlists/${pl}`)).json()).toMatchObject({ name: 'P', items });
    expect(mock.commands.length).toBe(sent);
    expect(await status()).toMatchObject({ state: 'running', entryId: items[0]!.entryId, total: 4 });
    // The same list with the playing entry kept is fine, and so is a save that does not touch the entries.
    expect((await patch(`/playlists/${pl}`, { items: items.slice(0, 2) })).statusCode).toBe(200);
    expect((await patch(`/playlists/${pl}`, { name: 'Renamed' })).statusCode).toBe(200);
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('lets a disabled playing entry finish, skips entries disabled while queued, and counts only enabled ones (points 2, 5, 14)', async () => {
    const { pl } = await four();
    const items = await entriesOf(pl);
    await put({ playlistId: pl });
    const res = await patch(`/playlists/${pl}`, { items: items.map((i, n) => ({ ...i, enabled: n === 2 })) });
    expect(res.statusCode).toBe(200);
    expect(await status()).toMatchObject({ entryId: items[0]!.entryId, index: 0, total: 1, state: 'running' });
    await until(async () => (await status()).state === 'finished');
    expect(playedEntries()).toEqual([items[0]!.entryId, items[2]!.entryId]); // A, then C
    expect(startsAfterClear()).toEqual([20]);
  });

  it('adds an entry at the end while it plays (point 8)', async () => {
    const a = await mkClip('A', 'cam-1', 0, 4);
    const b = await mkClip('B', 'cam-1', 10, 4);
    const pl = await mkPlaylist([{ clipId: a }]);
    const items = await entriesOf(pl);
    await put({ playlistId: pl });
    await patch(`/playlists/${pl}`, { items: [...items, { clipId: b }] });
    expect(await status()).toMatchObject({ total: 2, queued: 1 });
    await until(async () => (await status()).state === 'finished');
    expect(mock.happened.filter((h) => h.startsWith('item_started'))).toHaveLength(2);
  });

  it('plays each entry at entry.speed ?? clip.speed, and a clip speed saved while it plays reaches the queued entries (point 12)', async () => {
    const a = await mkClip('A', 'cam-1', 0, 4);
    const b = await mkClip('B', 'cam-1', 10, 4);
    const c = await mkClip('C', 'cam-1', 20, 4);
    await patch(`/clips/${b}`, { speed: 0.5 });
    const pl = await mkPlaylist([{ clipId: a }, { clipId: b }, { clipId: c, speed: 0.25 }]);
    await put({ playlistId: pl });
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next').map((c) => c['speed'])).toEqual([0.5, 0.25]);
    // The clip B is queued: its new speed is sent again after the queue is cleared. An entry with its own speed keeps it.
    expect((await patch(`/clips/${b}`, { speed: 0.25 })).statusCode).toBe(200);
    expect(mock.commands.map((c) => c['cmd']).slice(-3)).toEqual(['clear_queue', 'cue_next', 'cue_next']);
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next').slice(-2).map((c) => c['speed'])).toEqual([0.25, 0.25]);
    expect((await patch(`/clips/${c}`, { speed: 1 })).statusCode).toBe(200);
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next').slice(-1).map((c) => c['speed'])).toEqual([0.25]);
    // A clip the run does not use changes nothing in Strom.
    const other = await mkClip('Z', 'cam-1', 40, 4);
    const sent = mock.commands.length;
    await patch(`/clips/${other}`, { speed: 0.5 });
    expect(mock.commands.length).toBe(sent);
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('refuses to delete the clip of the entry that is playing, and rebuilds when a queued clip is deleted', async () => {
    const { ids, pl } = await four();
    await put({ playlistId: pl });
    const refused = await app.inject({ method: 'DELETE', url: `/api/v1/clips/${ids[0]}` });
    expect(refused.statusCode).toBe(409);
    expect((await app.inject(`/api/v1/clips/${ids[0]}`)).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/clips/${ids[1]}` })).statusCode).toBe(204);
    expect(startsAfterClear()).toEqual([20, 30]);
    expect(await status()).toMatchObject({ total: 3, queued: 2 });
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('a Play playlist after a stop starts from the saved list with nothing passed (point 15)', async () => {
    const { pl } = await four();
    const items = await entriesOf(pl);
    await put({ playlistId: pl });
    await patch(`/playlists/${pl}`, { items: [items[3]!, items[0]!, items[1]!, items[2]!] }); // D is above the playing A: passed in this run
    await app.inject({ method: 'DELETE', url: url('') });
    mock.commands.length = 0;
    const res = await put({ playlistId: pl });
    expect(res.json()).toMatchObject({ entryId: items[3]!.entryId, index: 0, round: 0, total: 4 });
    expect(mock.commands.find((c) => c['cmd'] === 'cue')).toMatchObject({ in: { t: sec(T0 + 30) } });
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('a start never cues a disabled entry, and says so when none is enabled', async () => {
    const a = await mkClip('A', 'cam-1', 0, 4);
    const b = await mkClip('B', 'cam-1', 10, 4);
    const pl = await mkPlaylist([{ clipId: a, enabled: false }, { clipId: b }]);
    const res = await put({ playlistId: pl });
    expect(res.json()).toMatchObject({ index: 1, total: 1 });
    expect(mock.commands.find((c) => c['cmd'] === 'cue')).toMatchObject({ in: { t: sec(T0 + 10) } });
    await app.inject({ method: 'DELETE', url: url('') });
    const none = await mkPlaylist([{ clipId: a, enabled: false }]);
    expect((await put({ playlistId: none })).statusCode).toBe(409);
  });

  it('the last of two saves at once wins (point 16)', async () => {
    const { pl } = await four();
    const items = await entriesOf(pl);
    await put({ playlistId: pl });
    const [r1, r2] = await Promise.all([
      patch(`/playlists/${pl}`, { items: [items[0]!, items[3]!, items[2]!, items[1]!] }),
      patch(`/playlists/${pl}`, { items: [items[0]!, items[2]!, items[1]!, items[3]!] }),
    ]);
    expect([r1.statusCode, r2.statusCode].every((s) => s === 200 || s === 409)).toBe(true);
    const stored = (await entriesOf(pl)).map((i) => i.entryId);
    // Whatever the store ended with is what Strom has queued behind A.
    const want = stored.slice(1, 3).map((id) => items.findIndex((i) => i.entryId === id) * 10);
    expect(startsAfterClear()).toEqual(want);
    await app.inject({ method: 'DELETE', url: url('') });
  });

  it('with auto-play off, a save while held changes what Next plays (point 13)', async () => {
    const a = await mkClip('A', 'cam-1', 0, 4);
    const b = await mkClip('B', 'cam-1', 10, 4);
    const c = await mkClip('C', 'cam-1', 20, 4);
    const pl = (await post('/playlists', { groupId: 'g1', name: 'H', autoPlay: false, items: [{ clipId: a }, { clipId: b }, { clipId: c }] })).json().id as string;
    const items = await entriesOf(pl);
    await put({ playlistId: pl });
    await until(async () => (await status()).state === 'held');
    await patch(`/playlists/${pl}`, { items: [items[0]!, items[2]!, items[1]!] });
    mock.commands.length = 0;
    const res = await act('next');
    expect(res.json()).toMatchObject({ entryId: items[2]!.entryId, index: 1 });
    expect(mock.commands.find((c) => c['cmd'] === 'cue')).toMatchObject({ in: { t: sec(T0 + 20) } });
    await app.inject({ method: 'DELETE', url: url('') });
  });
});

describe('a running playlist takes a change of "At clip end" through the library routes (#138)', () => {
  beforeEach(() => setup(true, undefined, undefined, 0.15));

  const patch = (path: string, payload: object) => app.inject({ method: 'PATCH', url: `/api/v1${path}`, payload });
  const status = async () => (await app.inject(url(''))).json();

  it('a PATCH of endAction reaches the run: the last entry gets a play with the new end action and nothing is cued again', async () => {
    const a = await mkClip('A', 'cam-1', 0, 4);
    const pl = (await post('/playlists', { groupId: 'g1', name: 'One', autoPlay: true, endAction: 'freeze', items: [{ clipId: a }] })).json().id as string;
    await put({ playlistId: pl });
    const ref = mock.commands.find((c) => c['cmd'] === 'cue')!['client_ref'];
    const res = await patch(`/playlists/${pl}`, { endAction: 'live' });
    expect(res.statusCode).toBe(200);
    expect(mock.commands.at(-1)).toEqual({ cmd: 'play', speed: 1, end_action: 'live', client_ref: ref });
    expect(mock.commands.filter((c) => c['cmd'] === 'cue')).toHaveLength(1);
    expect(await status()).toMatchObject({ state: 'running', index: 0 });
    await act('pause');
    expect((await patch(`/playlists/${pl}`, { endAction: 'freeze' })).statusCode).toBe(200);
    expect(mock.commands.at(-1)).toEqual({ cmd: 'pause' }); // paused: sent with the resume
    await act('resume');
    expect(mock.commands.at(-1)).toEqual({ cmd: 'play', speed: 1, end_action: 'freeze', client_ref: ref });
  });

  it('with auto-play off, next after the change goes live', async () => {
    const a = await mkClip('A', 'cam-1', 0, 4);
    const pl = (await post('/playlists', { groupId: 'g1', name: 'One', autoPlay: false, endAction: 'freeze', items: [{ clipId: a }] })).json().id as string;
    await put({ playlistId: pl });
    await until(async () => (await status()).state === 'held');
    await patch(`/playlists/${pl}`, { endAction: 'live' });
    await act('next');
    expect(mock.commands.at(-1)).toEqual({ cmd: 'live' });
  });
});

describe('a clip plays the channels it chose when cued on its own (ADR-0022, #201)', () => {
  const member = (role: string) => ({ id: `m-${role}`, role, container_mapping: { audio_track: { channel_range: '0_1' } } });
  /** The fake store, with `cam-1` a flow of three audio channels. */
  const withChannels = () => {
    const tams = fakeTams({ 'cam-1': [0, 100], 'cam-2': [0, 100] });
    const get = async (path: string): Promise<unknown> => {
      const flow = await tams.get(path);
      return path === '/flows/cam-1' ? { ...(flow as object), flow_collection: [member('A'), member('B'), member('C')] } : flow;
    };
    return get;
  };

  it('sends the clip\'s list, dropping the indices its camera no longer has', async () => {
    await setup(true, undefined, withChannels());
    const a = await mkClip('Goal', 'cam-1', 0, 4);
    await app.inject({ method: 'PATCH', url: `/api/v1/clips/${a}`, payload: { audioChannels: [2, 0, 5] } });
    expect((await clipPut({ clipId: a })).statusCode).toBe(200);
    expect(mock.audioCommands.at(-1)).toMatchObject({ cmd: 'audio', on: true, audio_tracks: [2, 0] });
  });

  it('sends an empty list as silence, and a clip with no list keeps its on/off and sends no list', async () => {
    await setup(true, undefined, withChannels());
    const a = await mkClip('Goal', 'cam-1', 0, 4);
    const b = await mkClip('Foul', 'cam-2', 10, 4);
    await app.inject({ method: 'PATCH', url: `/api/v1/clips/${a}`, payload: { audioChannels: [] } });
    await clipPut({ clipId: a });
    expect(mock.audioCommands.at(-1)).toMatchObject({ cmd: 'audio', on: false, audio_tracks: [] });
    await clipPut({ clipId: b });
    expect(mock.audioCommands.at(-1)).toMatchObject({ cmd: 'audio', on: true });
    expect(mock.audioCommands.at(-1)).not.toHaveProperty('audio_tracks');
    await app.inject({ method: 'PATCH', url: `/api/v1/clips/${b}`, payload: { audio: false } });
    await clipPut({ clipId: b });
    expect(mock.audioCommands.at(-1)).toMatchObject({ cmd: 'audio', on: false });
    expect(mock.audioCommands.at(-1)).not.toHaveProperty('audio_tracks');
  });

  it('sends the list as it is when the camera\'s channels cannot be read', async () => {
    await setup(true, undefined, fakeTams({ 'cam-1': [0, 100] }).get);
    const a = await mkClip('Goal', 'cam-1', 0, 4);
    await app.inject({ method: 'PATCH', url: `/api/v1/clips/${a}`, payload: { audioChannels: [1, 3] } });
    await clipPut({ clipId: a });
    expect(mock.audioCommands.at(-1)).toMatchObject({ on: true, audio_tracks: [1, 3] });
  });
});
