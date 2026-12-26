import { afterEach, describe, expect, it } from 'vitest';
import { offlineClips } from '../lib/playlist-export.js';
import type { RunnerItem } from '../lib/playlist-runner.js';
import { readPlayerFeatures, stromVideoFields } from '../lib/replay-link.js';
import { StromClient } from '../lib/strom.js';
import { StromEvents } from '../lib/strom-events.js';
import type { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { fakeDb } from './fake-db.js';
import { MockStrom, type MockOptions } from './mock-strom.js';

/** Video transitions between playlist entries, as sent to Strom (#332). */

const sec = (s: number) => (BigInt(s) * 1_000_000_000n).toString();
const T0 = 1_800_000_000;
const until = async (check: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const FEATURES = ['source_switch', 'cue_next', 'audio_transitions', 'clip_audio_tracks', 'video_transitions'];
const OFFLINE = ['mode', 'source', 'clips'];
const GROUP = 'studio-g1-a';

let mock: MockStrom;
let strom: StromClient;
let app: Awaited<ReturnType<typeof buildServer>> | undefined;

async function apiUp(opts: MockOptions = {}) {
  mock = new MockStrom({ features: FEATURES, ...opts });
  mock.addGroup('f1', 'studio-g1');
  mock.addGroup('f1', GROUP);
  strom = new StromClient({ url: await mock.listen(), key: undefined });
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, fakeDb(), { strom, stromEvents: new StromEvents(strom, 50), tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient });
}
const down = async () => {
  await app?.close();
  app = undefined;
  await mock?.close();
};
afterEach(down);

const send = async (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'GET', path: string, payload?: object) => (await app!.inject({ method, url: `/api/v1${path}`, ...(payload ? { payload } : {}) })).json() as Record<string, any>;
const PLAY = '/groups/g1/playback/playlist';
const state = async () => (await send('GET', PLAY))['state'] as string;
const cues = () => mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
const VIDEO = ['video_transition', 'video_fade_in', 'video_fade_out'];
const videoOf = (c: Record<string, unknown>) => Object.fromEntries(Object.entries(c).filter(([k]) => VIDEO.includes(k)));
const otherOf = (c: Record<string, unknown>) => Object.fromEntries(Object.entries(c).filter(([k]) => !VIDEO.includes(k) && k !== 'client_ref'));
const sent = () => cues().map((c) => ({ cmd: c['cmd'], ...videoOf(c) }));
const cameras = () => cues().map((c) => String(c['source']).split('/').pop());

const clips = async (...names: string[]) => {
  const ids: string[] = [];
  for (const [i, streamId] of names.entries()) ids.push((await send('POST', '/clips', { groupId: 'g1', name: `C${i}`, streamId, inT: sec(T0 + 10 * i), outT: sec(T0 + 10 * i + 2) }))['id'] as string);
  return ids;
};
const playlist = async (items: object[], extra: object = {}) => (await send('POST', '/playlists', { groupId: 'g1', name: 'P', autoPlay: true, items, ...extra }))['id'] as string;
const patch = (id: string, body: object) => send('PATCH', `/playlists/${encodeURIComponent(id)}`, body);
const play = async (id: string, extra: object = {}) => expect(await send('PUT', PLAY, { playlistId: id, ...extra })).toMatchObject({ running: true });
const playThrough = async (id: string) => {
  mock.commands.length = 0;
  await play(id);
  await until(async () => (await state()) === 'finished');
};
const exportDone = async (path: string) => {
  const job = await send('POST', path);
  await until(async () => {
    const s = await send('GET', `/exports/${job['jobId']}`);
    if (s['state'] === 'failed') throw new Error(s['error']);
    // The mock numbers its flows: a test with a second export has a later one. An end of stream for a flow that is gone is ignored.
    if (s['path'] === 'offline' && mock.createdFlows.length > 0) for (const n of [1, 2, 3]) mock.sendPipelineEos(`flow-${n}`);
    return s['state'] === 'finished';
  });
  return job;
};
const exportPlaylist = (id: string) => exportDone(`/playlists/${encodeURIComponent(id)}/export`);
const offlineItems = () => JSON.parse((mock.createdFlows[0]!['blocks'] as any[]).find((b) => b.block_definition_id === 'builtin.media_player').properties.clips) as Record<string, unknown>[];

const settings = { videoTransition: { type: 'vFade', durationMs: 600, alignment: 'start', fadeColour: '#FF0000', wipeDirection: 'rightToLeft', fadeInMs: 1000, fadeOutMs: 1000 } };
const base = { duration_ms: 600, alignment: 'start', curve: 'linear' };
const FADE = { duration_ms: 1000, color: '#FF0000' };
const into = { ...base, type: 'v_fade', color: '#FF0000' };
const mixed = { type: 'mix', duration_ms: 400, alignment: 'centred', curve: 'linear' };
const three = async (extra: object = settings, entries: object[] = [{}, {}, {}]) => {
  const ids = await clips('cam-1', 'cam-2', 'cam-3');
  return playlist(ids.map((clipId, i) => ({ clipId, ...entries[i] })), extra);
};
/** What a playlist of `three` with `settings` sends, in playback and export. */
const WANT = [{ video_fade_in: FADE }, { video_transition: into }, { video_transition: into, video_fade_out: FADE }];

describe('playback and export send the video transitions to Strom (#332)', () => {
  it('sends each entry\'s transition and the playlist fades in its colour, under Strom\'s names; colour only on fades, direction only on a wipe', async () => {
    await apiUp();
    await play(await three(settings, [{}, { videoTransition: { type: 'wipe' } }, { videoTransition: { type: 'fadeIn' } }]));
    await until(async () => (await state()) === 'finished');
    expect(sent()).toEqual([
      { cmd: 'cue', video_fade_in: FADE },
      { cmd: 'cue_next', video_transition: { ...base, type: 'wipe', direction: 'right_to_left' } },
      { cmd: 'cue_next', video_transition: { ...base, type: 'fade_in', color: '#FF0000' }, video_fade_out: FADE },
    ]);
  });

  it('sends the same in playback, a real-time export and an offline export', async () => {
    await apiUp();
    const id = await three();
    await playThrough(id);
    expect(cues().map(videoOf)).toEqual(WANT);
    mock.commands.length = 0;
    await exportPlaylist(id);
    expect(cues().map(videoOf)).toEqual(WANT);
    await down();
    await apiUp({ mediaPlayerProperties: OFFLINE });
    await exportPlaylist(await three());
    expect(offlineItems().map(videoOf)).toEqual(WANT);
  });

  it('with auto-play off plays with none, but exports with all', async () => {
    await apiUp();
    const id = await three({ ...settings, autoPlay: false });
    await play(id);
    for (const index of [0, 1]) {
      await until(async () => (await send('GET', PLAY))['state'] === 'held' && (await send('GET', PLAY))['index'] === index);
      await send('POST', `${PLAY}/next`);
    }
    await until(async () => (await state()) === 'held');
    expect(sent()).toEqual([{ cmd: 'cue' }, { cmd: 'cue' }, { cmd: 'cue' }]);
    await send('DELETE', PLAY);
    mock.commands.length = 0;
    await exportPlaylist(id);
    expect(cues().map(videoOf)).toEqual(WANT);
  });

  it('uses the next playing entry\'s transition across a skipped one, and only the fade-in on the first of a run started in the middle', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2', 'cam-3', 'cam-4');
    const id = await playlist(
      [{ clipId: ids[0] }, { clipId: ids[1], videoTransition: { type: 'wipe' } }, { clipId: ids[2], enabled: false }, { clipId: ids[3], videoTransition: { durationMs: 900 } }],
      { videoTransition: { type: 'mix', fadeInMs: 300 } },
    );
    await play(id, { startIndex: 1 });
    await until(async () => (await state()) === 'finished');
    expect(cameras()).toEqual(['cam-2', 'cam-4']);
    expect(sent()).toEqual([{ cmd: 'cue', video_fade_in: { duration_ms: 300, color: '#000000' } }, { cmd: 'cue_next', video_transition: { ...mixed, duration_ms: 900 } }]);
  });

  it('with loop, uses the first entry\'s transition from the last back to it, fades in once and never across the loop', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2');
    await play(await playlist([{ clipId: ids[0], videoTransition: { durationMs: 700 } }, { clipId: ids[1] }], { endAction: 'loop', videoTransition: { type: 'mix', fadeInMs: 500, fadeOutMs: 500 } }));
    await until(() => cues().length >= 4);
    await send('DELETE', PLAY);
    expect(sent().slice(0, 4)).toEqual([
      { cmd: 'cue', video_fade_in: { duration_ms: 500, color: '#000000' } },
      { cmd: 'cue_next', video_transition: mixed },
      { cmd: 'cue_next', video_transition: { ...mixed, duration_ms: 700 } },
      { cmd: 'cue_next', video_transition: mixed },
    ]);
    expect(sent().some((c) => 'video_fade_out' in c)).toBe(false);
  });

  const running = async () => {
    await apiUp({ timeScale: 1, features: ['source_switch', 'cue_next', 'video_transitions'] });
    const ids = await clips('cam-1', 'cam-2', 'cam-3');
    const items = ids.map((clipId) => ({ clipId }));
    const id = await playlist(items, { videoTransition: { type: 'mix' } });
    await play(id);
    const saved = (await send('GET', `/playlists/${encodeURIComponent(id)}`))['items'] as Record<string, unknown>[];
    mock.commands.length = 0;
    return { id, ids, saved };
  };
  /** The queue is replaced in one command: a `clear_queue` would end a transition that is running. */
  const requeued = async () => {
    await until(() => cues().length === 2);
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue_next', 'cue_next']);
    expect(mock.commands.map((c) => c['replace'])).toEqual([true, undefined]);
    expect(mock.waiting(GROUP)).toBe(2);
  };

  it('takes a changed setting during a run from the entries not yet started', async () => {
    const { id } = await running();
    await patch(id, { videoTransition: { durationMs: 700, fadeOutMs: 800, fadeColour: '#ffffff' } });
    await requeued();
    const t = { ...mixed, duration_ms: 700 };
    expect(sent()).toEqual([{ cmd: 'cue_next', video_transition: t }, { cmd: 'cue_next', video_transition: t, video_fade_out: { duration_ms: 800, color: '#ffffff' } }]);
    await send('DELETE', PLAY);
  });

  it('takes a changed In, Out and speed during a run, sending the same settings', async () => {
    const { id, ids, saved } = await running();
    await send('PATCH', `/clips/${encodeURIComponent(ids[1]!)}`, { inT: sec(T0 + 11), outT: sec(T0 + 15) });
    await until(() => cues().length >= 1);
    await patch(id, { items: saved.map((it, i) => (i === 2 ? { ...it, speed: 0.5 } : it)) });
    await until(() => cues().some((c) => c['speed'] === 0.5));
    expect(cues().some((c) => (c['in'] as { t: string }).t === sec(T0 + 11) && (c['out'] as { t: string }).t === sec(T0 + 15))).toBe(true);
    for (const c of cues()) expect(videoOf(c)).toEqual({ video_transition: mixed });
    expect(mock.commands.some((c) => c['cmd'] === 'clear_queue')).toBe(false);
    await send('DELETE', PLAY);
  });

  it('takes a changed order during a run, each entry keeping its own transition', async () => {
    const { id, saved } = await running();
    await patch(id, { items: [saved[0], { ...saved[2], videoTransition: { type: 'wipe' } }, saved[1]] });
    await requeued();
    expect(cameras()).toEqual(['cam-3', 'cam-2']);
    expect(sent()).toEqual([
      { cmd: 'cue_next', video_transition: { ...mixed, type: 'wipe', direction: 'left_to_right' } },
      { cmd: 'cue_next', video_transition: mixed },
    ]);
    await send('DELETE', PLAY);
  });

  it('keeps audio and video side by side on an entry', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2');
    await playThrough(await playlist([{ clipId: ids[0] }, { clipId: ids[1], audioTransition: { durationMs: 900 }, videoTransition: { type: 'mix' } }], { audioTransition: { fadeOutMs: 200 }, videoTransition: { fadeOutMs: 300 } }));
    expect(cues()[1]).toMatchObject({ transition: { type: 'mix', duration_ms: 900 }, fade_out_ms: 200, video_transition: mixed, video_fade_out: { duration_ms: 300, color: '#000000' } });
  });

  it('changes nothing else: audio fields, In, Out, speed and total time are the same with Cut and with Mix', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2');
    const runs: unknown[] = [];
    for (const type of ['cut', 'mix']) {
      const id = await playlist(ids.map((clipId) => ({ clipId })), { audioTransition: { type: 'mix', fadeInMs: 100 }, videoTransition: { type } });
      await playThrough(id);
      const commands = cues().map(otherOf);
      const job = await exportPlaylist(id);
      runs.push({ commands, totalMs: job['totalMs'] });
      await send('DELETE', `/exports/${job['jobId']}`).catch(() => undefined);
    }
    expect(runs[1]).toEqual(runs[0]);
  });

  it('sends an all-cut playlist, whatever its other settings, as one with no video settings', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2');
    const runs: unknown[] = [];
    for (const extra of [{}, { videoTransition: { type: 'cut', durationMs: 900, alignment: 'end', fadeColour: '#ffffff' } }]) {
      await playThrough(await playlist(ids.map((clipId) => ({ clipId })), extra));
      expect(sent()).toEqual([{ cmd: 'cue' }, { cmd: 'cue_next' }]);
      runs.push(cues().map((c) => Object.keys(c).sort()));
    }
    expect(runs[1]).toEqual(runs[0]);
  });

  it('on a Strom without video_transitions sends exactly what it sends with no video settings, in playback and both exports', async () => {
    for (const mediaPlayerProperties of [undefined, OFFLINE]) {
      await apiUp({ features: FEATURES.filter((f) => f !== 'video_transitions'), ...(mediaPlayerProperties ? { mediaPlayerProperties } : {}) });
      const ids = await clips('cam-1', 'cam-2');
      const runs: unknown[] = [];
      for (const extra of [{}, settings]) {
        const id = await playlist(ids.map((clipId) => ({ clipId })), { audioTransition: { fadeInMs: 100 }, ...extra });
        await playThrough(id);
        const played = cues().map(otherOf);
        expect(sent()).toEqual([{ cmd: 'cue' }, { cmd: 'cue_next' }]);
        mock.commands.length = 0;
        mock.createdFlows.length = 0;
        const job = await exportPlaylist(id);
        const exported = mediaPlayerProperties ? offlineItems() : cues().map(otherOf);
        expect(exported.map(videoOf)).toEqual([{}, {}]);
        runs.push({ played, exported });
        await app!.inject({ method: 'DELETE', url: `/api/v1/exports/${job['jobId']}` });
      }
      expect(runs[1]).toEqual(runs[0]);
      await down();
    }
  });

  it('sends no video fields for a clip on its own', async () => {
    await apiUp({ mediaPlayerProperties: OFFLINE });
    const [id] = await clips('cam-1');
    await send('PATCH', '/settings/video-transition', settings.videoTransition);
    await exportDone(`/clips/${encodeURIComponent(id!)}/export`);
    expect(offlineItems().map(videoOf)).toEqual([{}]);
  });

  it('tells the Studio whether Strom has video transitions, and false when Strom cannot be reached', async () => {
    await apiUp();
    expect(await send('GET', '/settings/video-transition/support')).toEqual({ transitions: true });
    await mock.close();
    expect(await send('GET', '/settings/video-transition/support')).toEqual({ transitions: false });
  });

  it('reads the feature by name, apart from the audio one', async () => {
    await apiUp({ features: ['video_transitions'] });
    expect(await readPlayerFeatures(strom)).toEqual({ audio: { transitions: false, clipTracks: false }, videoTransitions: true });
  });
});

describe('the video fields and the offline list', () => {
  const item = (n: number, extra: Partial<RunnerItem> = {}): RunnerItem => ({ entryId: `e-${n}`, enabled: true, clipId: `clip:${n}`, name: `${n}`, source: `tams+https://g/flows/cam${n}`, inT: sec(T0 + 10 * n), outT: sec(T0 + 10 * n + 2), speed: 1, audio: true, ...extra });
  const mix = { type: 'mix', durationMs: 400, alignment: 'centred', curve: 'linear', fadeColour: '#000000', wipeDirection: 'leftToRight' } as const;

  it('leaves a fade of 0 ms out', () => {
    expect(stromVideoFields({ videoFadeIn: { durationMs: 0, color: '#000000' }, videoFadeOut: { durationMs: 0, color: '#000000' } })).toEqual({});
  });

  it('puts no transition on the first item, the fade-in on the first only and the fade-out on the last only', () => {
    const fades = { videoFadeIn: { durationMs: 100, color: '#000000' }, videoFadeOut: { durationMs: 200, color: '#000000' } };
    const list = JSON.parse(offlineClips([item(0, { enabled: false }), item(1, { videoTransition: mix }), item(2, { videoTransition: mix }), item(3, { enabled: false })], undefined, fades)) as Record<string, unknown>[];
    expect(list.map(videoOf)).toEqual([{ video_fade_in: { duration_ms: 100, color: '#000000' } }, { video_transition: mixed, video_fade_out: { duration_ms: 200, color: '#000000' } }]);
  });
});
