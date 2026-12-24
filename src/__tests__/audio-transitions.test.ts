import { afterEach, describe, expect, it } from 'vitest';
import { offlineClips } from '../lib/playlist-export.js';
import { PlaylistRunner, type RunnerItem, type RunnerOptions } from '../lib/playlist-runner.js';
import { readAudioFeatures, StromReplayLink } from '../lib/replay-link.js';
import { StromClient } from '../lib/strom.js';
import { StromEvents } from '../lib/strom-events.js';
import type { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { fakeDb } from './fake-db.js';
import { MockStrom, type MockOptions } from './mock-strom.js';

/** Audio transitions between playlist entries, as sent to Strom (#311). */

const sec = (s: number) => (BigInt(s) * 1_000_000_000n).toString();
const T0 = 1_800_000_000;
const until = async (check: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const FEATURES = ['source_switch', 'cue_next', 'audio_transitions', 'clip_audio_tracks'];
const GROUP = 'studio-g1-a';

let mock: MockStrom;
let strom: StromClient;
let app: Awaited<ReturnType<typeof buildServer>> | undefined;

async function mockUp(opts: MockOptions = {}) {
  mock = new MockStrom({ features: FEATURES, ...opts });
  mock.addGroup('f1', 'studio-g1');
  mock.addGroup('f1', GROUP);
  strom = new StromClient({ url: await mock.listen(), key: undefined });
}
async function apiUp(opts: MockOptions = {}) {
  await mockUp(opts);
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, fakeDb(), { strom, stromEvents: new StromEvents(strom, 50), tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient });
}
afterEach(async () => {
  await app?.close();
  app = undefined;
  await mock?.close();
});

const send = async (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'GET', path: string, payload?: object) => (await app!.inject({ method, url: `/api/v1${path}`, ...(payload ? { payload } : {}) })).json() as Record<string, any>;
const PLAY = '/groups/g1/playback/playlist';
const state = async () => (await send('GET', PLAY))['state'] as string;
/** The `cue` and `cue_next` commands, by camera, with their audio fields. */
const cues = () => mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
const AUDIO = ['audio_tracks', 'transition', 'fade_in_ms', 'fade_out_ms'];
const audioOf = (c: Record<string, unknown>) => Object.fromEntries(Object.entries(c).filter(([k]) => AUDIO.includes(k)));
const sent = () => cues().map((c) => ({ cmd: c['cmd'], ...audioOf(c) }));

const clips = async (...cameras: string[]) => {
  const ids: string[] = [];
  for (const [i, streamId] of cameras.entries()) ids.push((await send('POST', '/clips', { groupId: 'g1', name: `C${i}`, streamId, inT: sec(T0 + 10 * i), outT: sec(T0 + 10 * i + 2) }))['id'] as string);
  return ids;
};
const playlist = async (items: object[], extra: object = {}) => (await send('POST', '/playlists', { groupId: 'g1', name: 'P', autoPlay: true, items, ...extra }))['id'] as string;
const play = async (id: string, extra: object = {}) => {
  const res = await send('PUT', PLAY, { playlistId: id, ...extra });
  expect(res).toMatchObject({ running: true });
};
const exportDone = async (id: string) => {
  const job = await send('POST', `/playlists/${encodeURIComponent(id)}/export`);
  await until(async () => {
    const s = await send('GET', `/exports/${job['jobId']}`);
    if (s['state'] === 'failed') throw new Error(s['error']);
    if (s['path'] === 'offline' && mock.createdFlows.length > 0) mock.sendPipelineEos('flow-1');
    return s['state'] === 'finished';
  });
};

const MIX = { type: 'mix', duration_ms: 200, alignment: 'centred', offset_ms: 0, curve: 'equal_power' };

describe('playback and export send the transitions to Strom', () => {
  const settings = { audioTransition: { type: 'vFade', durationMs: 600, alignment: 'start', offsetMs: -100, curve: 'linear', fadeInMs: 1000, fadeOutMs: 1000 } };
  const into = { type: 'v_fade', duration_ms: 600, alignment: 'start', offset_ms: -100, curve: 'linear' };
  const three = async (extra: object = settings, entries: object[] = [{}, {}, {}]) => {
    const ids = await clips('cam-1', 'cam-2', 'cam-3');
    return playlist(ids.map((clipId, i) => ({ clipId, ...entries[i] })), extra);
  };

  it('plays with each entry\'s transition and the playlist fades of 1000 ms, under Strom\'s names', async () => {
    await apiUp();
    await play(await three(settings, [{}, { audioTransition: { type: 'fadeIn' } }, { audioTransition: { type: 'fadeOut' } }]));
    await until(async () => (await state()) === 'finished');
    expect(sent()).toEqual([
      { cmd: 'cue', fade_in_ms: 1000 },
      { cmd: 'cue_next', transition: { ...into, type: 'fade_in' } },
      { cmd: 'cue_next', transition: { ...into, type: 'fade_out' }, fade_out_ms: 1000 },
    ]);
  });

  it('sends the same in a real-time export and in an offline export', async () => {
    const want = [{ fade_in_ms: 1000 }, { transition: into }, { transition: into, fade_out_ms: 1000 }];
    await apiUp();
    await exportDone(await three());
    expect(cues().map(audioOf)).toEqual(want);
    await app!.close();
    await mock.close();
    await apiUp({ mediaPlayerProperties: ['mode', 'source', 'clips'] });
    await exportDone(await three());
    const items = JSON.parse((mock.createdFlows[0]!['blocks'] as any[]).find((b) => b.block_definition_id === 'builtin.media_player').properties.clips) as Record<string, unknown>[];
    expect(items.map(audioOf)).toEqual(want);
  });

  it('with auto-play off plays with no transition and no fade, but exports with both', async () => {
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
    await exportDone(id);
    expect(cues().map(audioOf)).toEqual([{ fade_in_ms: 1000 }, { transition: into }, { transition: into, fade_out_ms: 1000 }]);
  });

  it('uses the next playing entry\'s transition across a skipped entry, and fades in when the run starts in the middle', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2', 'cam-3', 'cam-4');
    const id = await playlist([{ clipId: ids[0] }, { clipId: ids[1] }, { clipId: ids[2], enabled: false }, { clipId: ids[3], audioTransition: { durationMs: 900 } }], { audioTransition: { fadeInMs: 300 } });
    await play(id, { startIndex: 1 });
    await until(async () => (await state()) === 'finished');
    expect(cues().map((c) => String(c['source']).split('/').pop())).toEqual(['cam-2', 'cam-4']);
    expect(sent()).toEqual([{ cmd: 'cue', fade_in_ms: 300 }, { cmd: 'cue_next', transition: { ...MIX, duration_ms: 900 } }]);
  });

  it('with loop, uses the first entry\'s transition from the last back to it, fades in once and never fades across the loop', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2');
    await play(await playlist([{ clipId: ids[0], audioTransition: { durationMs: 400 } }, { clipId: ids[1] }], { endAction: 'loop', audioTransition: { fadeInMs: 500, fadeOutMs: 500 } }));
    await until(() => cues().length >= 5);
    await send('DELETE', PLAY);
    expect(sent().slice(0, 4)).toEqual([
      { cmd: 'cue', fade_in_ms: 500 },
      { cmd: 'cue_next', transition: MIX },
      { cmd: 'cue_next', transition: { ...MIX, duration_ms: 400 } },
      { cmd: 'cue_next', transition: MIX },
    ]);
    expect(sent().some((c) => 'fade_out_ms' in c)).toBe(false);
  });

  it('takes a change during a run from the entries not yet started, replacing the queue in one command', async () => {
    await apiUp({ timeScale: 1 });
    const ids = await clips('cam-1', 'cam-2', 'cam-3');
    const id = await playlist(ids.map((clipId) => ({ clipId })));
    await play(id);
    mock.commands.length = 0;
    await send('PATCH', `/playlists/${encodeURIComponent(id)}`, { audioTransition: { durationMs: 700, fadeInMs: 900, fadeOutMs: 800 } });
    await until(() => cues().length === 2);
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue_next', 'cue_next']); // no clear_queue, which would end a running transition
    expect(mock.commands.map((c) => c['replace'])).toEqual([true, undefined]);
    expect(sent()).toEqual([{ cmd: 'cue_next', transition: { ...MIX, duration_ms: 700 } }, { cmd: 'cue_next', transition: { ...MIX, duration_ms: 700 }, fade_out_ms: 800 }]);
    expect(mock.waiting(GROUP)).toBe(2);
    await send('DELETE', PLAY);
  });

  it('keeps an existing playlist as it was: a plain cut and fades of 0 are not sent', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2');
    const id = await playlist(ids.map((clipId) => ({ clipId })), { audioTransition: { type: 'cut' } });
    await play(id);
    await until(async () => (await state()) === 'finished');
    expect(sent()).toEqual([{ cmd: 'cue' }, { cmd: 'cue_next' }]);
    // A cut that is moved off the boundary is a setting of its own and is sent.
    await send('PATCH', `/playlists/${encodeURIComponent(id)}`, { audioTransition: { offsetMs: -50 } });
    mock.commands.length = 0;
    await play(id);
    await until(async () => (await state()) === 'finished');
    expect(sent()[1]).toMatchObject({ transition: { type: 'cut', offset_ms: -50 } });
  });

  it('sends each entry\'s channels with its clip, turns the audio on once before the first cue and sends no audio command at a start', async () => {
    await apiUp();
    const ids = await clips('cam-1', 'cam-2', 'cam-3');
    await play(await playlist([{ clipId: ids[0], audioChannels: [0, 2] }, { clipId: ids[1], audioChannels: [] }, { clipId: ids[2] }]));
    await until(async () => (await state()) === 'finished');
    expect(cues().map((c) => c['audio_tracks'])).toEqual([[0, 2], [], undefined]);
    expect(mock.audioCommands).toEqual([{ cmd: 'audio', on: true }]);
  });

  it('on a Strom without the features sends what it sent before, in playback and export', async () => {
    await apiUp({ features: ['source_switch', 'cue_next'], mediaPlayerProperties: ['mode', 'source', 'clips'] });
    const id = await three(settings, [{ audioChannels: [1] }, {}, {}]);
    await play(id);
    await until(async () => (await state()) === 'finished');
    expect(cues().map((c) => Object.keys(c).sort().join())).toEqual([
      'client_ref,cmd,end_action,in,out,source',
      'client_ref,cmd,end_action,in,out,source,speed',
      'client_ref,cmd,end_action,in,out,source,speed',
    ]);
    await until(() => mock.audioCommands.length === 3);
    expect(mock.audioCommands[0]).toEqual({ cmd: 'audio', on: true, audio_tracks: [1] });
    await exportDone(id);
    const items = JSON.parse((mock.createdFlows[0]!['blocks'] as any[]).find((b) => b.block_definition_id === 'builtin.media_player').properties.clips) as Record<string, unknown>[];
    expect(items.map(audioOf)).toEqual([{ audio_tracks: [1] }, {}, {}]);
  });

  it('keeps the total time and every entry\'s In and Out the same with Cut and with Mix', async () => {
    await apiUp({ mediaPlayerProperties: ['mode', 'source', 'clips'] });
    const ids = await clips('cam-1', 'cam-2');
    const runs: unknown[] = [];
    for (const type of ['cut', 'mix']) {
      const id = await playlist(ids.map((clipId) => ({ clipId })), { audioTransition: { type } });
      mock.commands.length = 0;
      await play(id);
      await until(async () => (await state()) === 'finished');
      const job = await send('POST', `/playlists/${encodeURIComponent(id)}/export`);
      runs.push({ totalMs: job['totalMs'], times: cues().map((c) => [c['in'], c['out'], c['speed']]) });
      await app!.inject({ method: 'DELETE', url: `/api/v1/exports/${job['jobId']}` });
    }
    expect(runs[1]).toEqual(runs[0]);
  });

  it('tells the Studio whether Strom has transitions, and false when Strom cannot be reached', async () => {
    await apiUp();
    expect(await send('GET', '/settings/audio-transition/support')).toEqual({ transitions: true });
    await mock.close();
    expect(await send('GET', '/settings/audio-transition/support')).toEqual({ transitions: false });
  });
});

describe('the runner and the offline list', () => {
  const item = (n: number, extra: Partial<RunnerItem> = {}): RunnerItem => ({ entryId: `e-${n}`, enabled: true, clipId: `clip:${n}`, name: `${n}`, source: `tams+https://g/flows/cam${n}`, inT: sec(T0 + 10 * n), outT: sec(T0 + 10 * n + 2), speed: 1, audio: true, ...extra });
  const mix = { type: 'mix', durationMs: 200, alignment: 'centred', offsetMs: 0, curve: 'equalPower' } as const;
  const run = async (items: RunnerItem[], opts: RunnerOptions) => {
    const runner = new PlaylistRunner(new StromReplayLink(strom, 'f1', GROUP, 50), items, { pollMs: 0, ...opts });
    await runner.start();
    await until(() => runner.status().state === 'finished');
  };

  it('reads the two features by name', async () => {
    await mockUp({ features: ['clip_audio_tracks'] });
    expect(await readAudioFeatures(strom)).toEqual({ transitions: false, clipTracks: true });
  });

  it('fades out at the out that includes the seconds held after the last entry', async () => {
    await mockUp();
    await run([item(1, { transition: mix })], { transitions: true, fadeOutMs: 1000, secondsAfter: 3 });
    expect(cues()).toMatchObject([{ out: { t: sec(T0 + 15) }, fade_out_ms: 1000 }]);
  });

  it('sends channels without transitions on a Strom that only takes a clip\'s tracks', async () => {
    await mockUp({ features: ['clip_audio_tracks'] });
    await run([item(1, { audio: false }), item(2, { transition: mix, audioChannels: [1] })], { clipTracks: true, fadeInMs: 500 });
    expect(sent()).toEqual([{ cmd: 'cue', audio_tracks: [] }, { cmd: 'cue_next', audio_tracks: [1] }]);
  });

  it('puts no transition on the first item of the offline list, the fade-in on the first only and the fade-out on the last only', () => {
    const list = JSON.parse(offlineClips([item(0, { enabled: false }), item(1, { transition: mix }), item(2, { transition: mix }), item(3, { enabled: false })], { fadeInMs: 100, fadeOutMs: 200 })) as Record<string, unknown>[];
    expect(list.map(audioOf)).toEqual([{ fade_in_ms: 100 }, { transition: MIX, fade_out_ms: 200 }]);
  });
});
