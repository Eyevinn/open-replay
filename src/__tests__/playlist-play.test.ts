import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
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
const url = (p: string) => `/api/v1/groups/g1/playback/playlist${p}`;
type Reply = { statusCode: number; json: () => Record<string, any> };
const post = async (path: string, payload: object): Promise<Reply> => (await app.inject({ method: 'POST', url: `/api/v1${path}`, payload })) as unknown as Reply;

async function setup(withClipPlayer: boolean, features?: string[], tamsGet?: (path: string) => Promise<unknown>) {
  mock = new MockStrom({ timeScale: 0.02, ...(features ? { features } : {}) });
  mock.addGroup('f1', 'studio-g1');
  if (withClipPlayer) {
    mock.addGroup('f1', 'studio-g1-a');
    mock.addGroup('f1', 'studio-g1-b');
  }
  const strom = new StromClient({ url: await mock.listen(), key: undefined });
  db = fakeDb();
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, { strom, tams: { host: 'gw.test', ...(tamsGet ? { get: tamsGet } : {}) } as unknown as TamsClient });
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
    // One camera, so clip player A is mixer input 1: it is put in preview, and Take sends it to air.
    expect(mock.mixerCalls).toContain('pvw cut 1');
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

  it('reports nothing running for a player that was never started', async () => {
    expect((await app.inject(url('?player=b'))).json()).toEqual({ running: false });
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

  it('stops from paused, and takes ?player', async () => {
    const { playlist } = await library();
    await put({ playlistId: playlist }, '?player=b');
    expect((await app.inject({ method: 'POST', url: url('/pause') })).statusCode).toBe(409); // player A runs nothing
    expect((await app.inject({ method: 'POST', url: url('/pause?player=b') })).json()).toMatchObject({ state: 'paused' });
    expect((await app.inject({ method: 'DELETE', url: url('?player=b') })).json()).toMatchObject({ running: false, state: 'stopped' });
    expect(mock.commands.slice(-3).map((c) => c['cmd'])).toEqual(['clear_queue', 'uncue', 'pause']);
  });
});

describe('the playhead in GET', () => {
  beforeEach(() => setup(true));
  const whole = (p: Record<string, number>) => Object.values(p).every((v) => Number.isInteger(v) && v >= 0);

  it('is read from Strom: null with nothing running and after a stop, numbers while it plays, paused or held', async () => {
    expect(await get('?player=b')).toEqual({ running: false });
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

  it('cues the clip on player B from its own camera and waits on the first frame', async () => {
    const { a } = await library();
    const res = await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a } });
    expect(res.json()).toEqual({ player: 'b', clipId: a, streamId: 'cam-1', playing: false });
    expect(mock.mixerCalls).toContain('pvw cut 2'); // player B is the second clip input, after the one camera
    expect(mock.commands).toHaveLength(1);
    expect(mock.commands[0]).toMatchObject({ cmd: 'cue', source: 'tams+https://gw.test/flows/cam-1', in: { t: sec(T0) }, out: { t: sec(T0 + 4) } });
  });

  it('takes the speed from the request, 1 by default, and not from the clip', async () => {
    const { a } = await library();
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, play: true } });
        expect(mock.commands[1]).toMatchObject({ cmd: 'play', speed: 1 }); // Strom's cue takes no speed; play carries it
    mock.commands.length = 0;
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, play: true, speed: 0.25 } });
        expect(mock.commands[1]).toMatchObject({ cmd: 'play', speed: 0.25 });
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

  it('leaves the preview alone when asked not to show the clip', async () => {
    const { a } = await library();
    await app.inject({ method: 'PUT', url: clipUrl(), payload: { clipId: a, preview: false } });
    expect(mock.mixerCalls).toEqual([]);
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
    app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, fakeDb(), { strom, tams: { host: 'gw.test' } as TamsClient });
    const { playlist } = await library();
    const res = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/no running replay/);
  });
});

describe('play with preview while the player is on air', () => {
  beforeEach(() => setup(true));
  it('puts clip player A in preview when it is not on air, and leaves PRV alone when it already is', async () => {
    const { playlist } = await library();
    const status = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    const a = status.clipPlayers.find((p: { player: string }) => p.player === 'a').index as number;
    mock.mixerCalls.length = 0;
    expect((await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, preview: true } })).statusCode).toBe(200);
    expect(mock.mixerCalls).toContain(`pvw cut ${a}`);
    await app.inject({ method: 'DELETE', url: url('') });
    // A goes on air, then the playlist is played again: there is nothing to take, so A stays out of PRV.
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/preview', payload: { source: 0 } });
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: a } });
    mock.mixerCalls.length = 0;
    expect((await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, preview: true } })).statusCode).toBe(200);
    expect(mock.mixerCalls.some((c) => c.startsWith('pvw'))).toBe(false);
    await app.inject({ method: 'DELETE', url: url('') });
  });
});

describe('play with program: the player goes on air by a cut, and PRV is left alone', () => {
  beforeEach(() => setup(true));

  it('cuts clip player A to program without touching the preview mixer', async () => {
    const { playlist } = await library();
    const status = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    const a = status.clipPlayers.find((p: { player: string }) => p.player === 'a').index as number;
    mock.mixerCalls.length = 0;
    const res = await app.inject({ method: 'PUT', url: url(''), payload: { playlistId: playlist, preview: true, program: true } });
    expect(res.statusCode).toBe(200);
    expect(mock.mixerCalls).toContain(`vm cut ${a}`);
    expect(mock.mixerCalls.some((c) => c.startsWith('pvw'))).toBe(false);
    await app.inject({ method: 'DELETE', url: url('') });
  });
});

describe('cue a clip with program: the player goes on air held on the first frame, and PRV is left alone', () => {
  beforeEach(() => setup(true));

  it('cuts clip player A to program without touching the preview mixer', async () => {
    const { a: clipId } = await library();
    const status = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    const a = status.clipPlayers.find((p: { player: string }) => p.player === 'a').index as number;
    mock.mixerCalls.length = 0;
    const res = await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=a', payload: { clipId, preview: false, program: true } });
    expect(res.statusCode).toBe(200);
    expect(mock.mixerCalls).toContain(`vm cut ${a}`);
    expect(mock.mixerCalls.some((c) => c.startsWith('pvw'))).toBe(false);
    expect(mock.commands.some((c) => c['cmd'] === 'play')).toBe(false);
  });
});

describe('a camera in PRV while clip player B has run a playlist', () => {
  beforeEach(() => setup(true));
  const preview = () => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/preview/camera', payload: { source: 0 } });
  const runOnB = (playlist: string) => app.inject({ method: 'PUT', url: url('?player=b'), payload: { playlistId: playlist } });

  it('takes B over from a playlist that runs there, and says so', async () => {
    mock.setRest('studio-g1', sec(T0 + 5), true);
    const { playlist } = await library();
    expect((await runOnB(playlist)).statusCode).toBe(200);
    const taken = await preview();
    expect(taken.statusCode).toBe(200);
    expect(taken.json().stoppedPlaylist).toBe(true);
    expect((await app.inject(url('?player=b'))).json().state).toBe('stopped');
  });

  it('uses clip player A for PRV while B is on program, and leaves the playlist on air alone', async () => {
    mock.setRest('studio-g1', sec(T0 + 5), true);
    const { playlist } = await library();
    expect((await runOnB(playlist)).statusCode).toBe(200);
    const status = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    const b = status.clipPlayers.find((p: { player: string }) => p.player === 'b').index as number;
    const a = status.clipPlayers.find((p: { player: string }) => p.player === 'a').index as number;
    expect((await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: b } })).statusCode).toBe(200);
    const shown = await preview();
    expect(shown.statusCode).toBe(200);
    expect(shown.json().player).toBe('a');
    expect(shown.json().stoppedPlaylist).toBeUndefined();
    // The playlist on B, which is on air, keeps running, and PRV now shows clip player A.
    expect((await app.inject(url('?player=b'))).json().running).toBe(true);
    const after = (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json();
    expect(after.mixer).toMatchObject({ program: b, preview: a });
    expect(after.previewCamera).toBe(0);
    await app.inject({ method: 'DELETE', url: url('?player=b') });
  });

  it('uses clip player B for PRV while A or a camera is on program', async () => {
    mock.setRest('studio-g1', sec(T0 + 5), true);
    expect((await preview()).json().player).toBe('b');
  });

  it('does not say a playlist was stopped when none ran, or one only ran to its end', async () => {
    mock.setRest('studio-g1', sec(T0 + 5), true);
    const { playlist } = await library();
    expect((await preview()).json().stoppedPlaylist).toBeUndefined();
    expect((await runOnB(playlist)).statusCode).toBe(200);
    await until(async () => (await app.inject(url('?player=b'))).json().state === 'finished');
    expect((await preview()).json().stoppedPlaylist).toBeUndefined();
  });
});

/** A fake store: each stream holds [from, to] seconds after T0. A stream not listed answers 404; `broken` ones throw `err`. */
function fakeTams(streams: Record<string, [number, number]>, opts: { broken?: Record<string, Error>; empty?: string[] } = {}) {
  const reads: string[] = [];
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
    const [from, to] = range;
    const at = path.includes('reverse_order') ? [T0 + to - 1, T0 + to] : [T0 + from, T0 + from + 1];
    return [{ timerange: `[${at[0]}:0_${at[1]}:0)` }];
  };
  return { get, reads };
}
const clipPut = (payload: object) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/clip?player=b', payload });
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
    const late = await mkClip('Late', 'cam-1', 98, 4);
    const ok = await mkClip('Fine', 'cam-1', 96, 4);
    for (const bad of [early, late]) {
      const pl = await put({ playlistId: await mkPlaylist([{ clipId: ok }, { clipId: bad }]) });
      expect(pl.statusCode).toBe(409);
      expect(pl.json().error).toMatch(/outside what stream/);
      const one = await clipPut({ clipId: bad });
      expect(one.statusCode).toBe(409);
      expect(one.json().error).toMatch(/outside what stream/);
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
