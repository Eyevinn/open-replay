import { describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { baseGroupOf, buildReplayFlow, endpointOf, isPrvGroup, prvGroupOf, replayGroupOf, stripColumns } from '../lib/replay-flow.js';
import { parseTimerange } from '../lib/streams.js';
import { StromClient } from '../lib/strom.js';
import { goLiveWhenReady } from '../lib/replay-live.js';
import { buildServer } from '../server.js';

import { TamsClient } from '../lib/tams.js';
import { startReplayFlow } from '../routes/playback.js';
import { CURRENT_SWITCHER_PROPERTIES, MockStrom } from './mock-strom.js';
const osc = (host: string) => ({ authMode: 'osc' as const, sourceOf: (id: string) => `tams+https://${host}/flows/${id}` });
const db = { server: { db: { get: async () => ({}) } }, docs: { config: { db: 'test' } } } as unknown as Db;
const base = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };

describe('buildReplayFlow on a local gateway', () => {
  it('uses tams+http and static auth for http://localhost:3500, and tams+https and osc for an OSC host', () => {
    const local = new TamsClient({ url: 'http://localhost:3500', serviceId: 's' });
    const members = [{ streamId: 'abc', label: 'A', key: 'a' }];
    const props = (c: { authMode: 'osc' | 'static'; sourceOf(id: string): string }) => (buildReplayFlow({ groupId: 'g-1', name: 'R', members }, c).blocks as { properties: Record<string, unknown> }[]).map((b) => b.properties).filter((p) => p['mode'] === 'timeline');
    for (const p of props(local)) expect(p).toMatchObject({ source: 'tams+http://localhost:3500/flows/abc', auth_mode: 'static' });
    for (const p of props(osc('t.eyevinn-tams-gateway.auto.prod.osaas.io'))) expect(p).toMatchObject({ source: 'tams+https://t.eyevinn-tams-gateway.auto.prod.osaas.io/flows/abc', auth_mode: 'osc' });
  });
});

describe('parseTimerange', () => {
  it('reads a range as epoch milliseconds', () => {
    expect(parseTimerange('[1764165000:500000000_1764165001:0)')).toEqual({ start: 1764165000500, end: 1764165001000 });
  });
  it('rejects text that is not a timerange', () => {
    expect(parseTimerange('nonsense')).toBeNull();
  });
});

describe('buildReplayFlow (ADR-0019: one flow, two groups, ONE switcher)', () => {
  const members = [{ streamId: 'abc', label: 'Cam 1' }, { streamId: 'def', label: 'Cam 2' }];
  const req = { groupId: 'g-5696da24', name: 'Second replay', srtUri: 'srt://127.0.0.1:5031?mode=caller', members };
  const flow = buildReplayFlow(req, osc('tams.example'));
  const byId = (id: string) => flow.blocks.find((b) => b['id'] === id)!;
  const props = (id: string) => byId(id)['properties'] as Record<string, unknown>;
  const links = flow.links.map((l) => `${l.from}>${l.to}`);
  const ids = flow.blocks.map((b) => String(b['id']));

  it('gives both clip players the live margin, so a group that goes live through its clip player keeps the cameras\' margin', () => {
    const withMargin = buildReplayFlow({ ...req, liveMarginMs: 1500 }, osc('tams.example'));
    const margin = (id: string) => (withMargin.blocks.find((b) => b['id'] === id)!['properties'] as Record<string, unknown>)['live_margin_ms'];
    expect([margin('clipa'), margin('clipb')]).toEqual([1500, 1500]);
    expect(props('clipa')).not.toHaveProperty('live_margin_ms');
  });

  it('is one flow named after the replay, with a player per camera in each of two groups, and a clip player in each', () => {
    expect(flow.name).toBe('Open Replay: Second replay');
    const players = flow.blocks.filter((b) => b['block_definition_id'] === 'builtin.media_player');
    expect(players.map((b) => b['id'])).toEqual(['cama1', 'cama2', 'clipa', 'camb1', 'camb2', 'clipb']);
    expect(['cama1', 'cama2'].map((id) => props(id)['group'])).toEqual(['studio-g-5696da24', 'studio-g-5696da24']);
    expect(['camb1', 'camb2'].map((id) => props(id)['group'])).toEqual(['studio-g-5696da24-prv', 'studio-g-5696da24-prv']);
    expect(props('clipa')).toMatchObject({ mode: 'timeline', group: 'studio-g-5696da24-a', auth_mode: 'osc', output_framerate: '25/1', source: 'tams+https://tams.example/flows/abc', follow_live: false });
    expect(props('clipb')).toMatchObject({ group: 'studio-g-5696da24-prv-a', follow_live: false });
    expect(props('cama1')['source']).toBe('tams+https://tams.example/flows/abc');
    expect(props('camb2')['source']).toBe('tams+https://tams.example/flows/def');
    for (const p of players) expect(props(String(p['id']))).toMatchObject({ output_framerate: '25/1', audio: true, layout_changes: true });
  });
  it('has exactly one switcher, `sw`, and none of the old ssa, ssb, busP, busV', () => {
    expect(flow.blocks.filter((b) => b['block_definition_id'] === 'builtin.strip_switcher').map((b) => b['id'])).toEqual(['sw']);
    for (const old of ['ssa', 'ssb', 'busP', 'busV', 'enc_strip_a', 'whep_strip_b']) expect(ids).not.toContain(old);
    expect(flow.blocks.some((b) => b['block_definition_id'] === 'builtin.vision_mixer')).toBe(false);
  });
  it('gives `sw` 2N+2 inputs, N strip tiles in 2 sets, 2 buses, audio, and program on a, preview on b', () => {
    expect(props('sw')).toMatchObject({ num_inputs: 6, strip_inputs: 2, strip_sets: 2, buses: 2, columns: 2, audio: true, program: 0, preview: 2, strip_set: 0, pgm_resolution: '1280x720', pgm_framerate: '25/1', strip_framerate: '25/1' });
  });
  it('starts on group b when it is on air: program on its first camera, preview on a\'s, the strip on b', () => {
    const b = buildReplayFlow({ ...req, onAir: 'b' }, osc('tams.example'));
    expect(b.blocks.find((x) => x['id'] === 'sw')!['properties']).toMatchObject({ program: 2, preview: 0, strip_set: 1 });
  });
  it('links inputs in the order a cameras, b cameras, clip a, clip b, video and audio, once each', () => {
    expect(links).toEqual(expect.arrayContaining([
      'cama1:video_out>sw:video_in_0', 'cama2:video_out>sw:video_in_1', 'camb1:video_out>sw:video_in_2', 'camb2:video_out>sw:video_in_3', 'clipa:video_out>sw:video_in_4', 'clipb:video_out>sw:video_in_5',
      'cama1:audio_out>sw:audio_in_0', 'camb2:audio_out>sw:audio_in_3', 'clipa:audio_out>sw:audio_in_4', 'clipb:audio_out>sw:audio_in_5',
    ]));
    expect(links.filter((l) => l.includes('>sw:')).length).toBe(12);
    // Every pad is linked once: no two links into one pad.
    const targets = flow.links.map((l) => l.to);
    expect(new Set(targets).size).toBe(targets.length);
  });
  it('has ONE strip encoder and ONE strip WHEP, video only', () => {
    expect(links).toEqual(expect.arrayContaining(['sw:strip_out>enc_strip:video_in', 'enc_strip:encoded_out>whep_strip:video_in']));
    expect(ids.filter((id) => id.startsWith('whep_'))).toEqual(['whep_strip', 'whep_pgm', 'whep_prv']);
    expect(ids.filter((id) => id.startsWith('enc_strip'))).toEqual(['enc_strip']);
    expect(ids.some((id) => id.startsWith('enc_cam') || id.includes('whep_clip'))).toBe(false);
    expect(props('whep_strip')).toMatchObject({ num_audio_tracks: 0 });
    expect(links.some((l) => l.includes('whep_strip') && l.includes('audio'))).toBe(false);
  });
  it('feeds the program encoder, WHEP and SRT from sw:pgm_out, and the preview encoder and WHEP from sw:prv_out', () => {
    expect(links).toEqual(expect.arrayContaining([
      'sw:pgm_out>enc_pgm:video_in', 'enc_pgm:encoded_out>whep_pgm:video_in', 'sw:pgm_out>q_air:sink', 'q_air:src>enc_air:video_in', 'enc_air:encoded_out>srt_air:video_in',
      'sw:prv_out>enc_prv:video_in', 'enc_prv:encoded_out>whep_prv:video_in',
    ]));
    expect(links.some((l) => l.startsWith('sw:prv_out>') && /q_air|enc_air|enc_pgm/.test(l))).toBe(false);
    expect(props('whep_pgm')['endpoint_id']).toBe(endpointOf('g-5696da24', 'pgm'));
    expect(props('whep_prv')['endpoint_id']).toBe(endpointOf('g-5696da24', 'prv'));
    expect(props('whep_strip')['endpoint_id']).toBe(endpointOf('g-5696da24', 'strip'));
    // All three are different, and the endpoint ids do not depend on which suffix of the replay id was used.
    expect(new Set(['pgm', 'prv', 'strip'].map((k) => endpointOf('g-5696da24', k as 'pgm'))).size).toBe(3);
    expect(endpointOf('g-5696da24-prv', 'pgm')).toBe(endpointOf('g-5696da24', 'pgm'));
  });
  it('carries the audio of each bus out of its audio out, through its level meter, to its own encoders (ADR-0018)', () => {
    expect(links).toEqual(expect.arrayContaining([
      'sw:audio_pgm_out>meter_pgm:audio_in', 'meter_pgm:audio_out>aenc_pgm:audio_in', 'aenc_pgm:encoded_out>whep_pgm:audio_in',
      'meter_pgm:audio_out>aenc_air:audio_in', 'aenc_air:encoded_out>srt_air:audio_in_0',
      'sw:audio_prv_out>meter_prv:audio_in', 'meter_prv:audio_out>aenc_prv:audio_in', 'aenc_prv:encoded_out>whep_prv:audio_in',
    ]));
    for (const m of ['meter_pgm', 'meter_prv']) {
      expect(byId(m)['block_definition_id']).toBe('builtin.meter');
      expect(props(m)['interval']).toBe(50);
    }
  });
  it('lays 4 cameras in one row, 5 to 8 in two rows of 4, and 9 or 10 in two rows of 5', () => {
    expect([1, 2, 4, 5, 8, 9, 10].map(stripColumns)).toEqual([1, 2, 4, 4, 4, 5, 5]);
  });
  it('has the 25 fps, encoder preference and SRT address it is given', () => {
    const encoders = flow.blocks.filter((b) => b['block_definition_id'] === 'builtin.videoenc');
    expect(encoders.length).toBeGreaterThan(0);
    for (const e of encoders) expect((e['properties'] as Record<string, unknown>)['encoder_preference']).toBe('auto');
    expect(props('srt_air')['srt_uri']).toBe(req.srtUri);
    expect(props('enc_pgm')['encoder_preference']).toBe('auto');
  });
  it('has no SRT output, no encoder for it and no queue when no output is given, and keeps the browser videos', () => {
    const bare = buildReplayFlow({ ...req, srtUri: undefined }, osc('tams.test'), 'software');
    const bareIds = bare.blocks.map((b) => b['id']);
    for (const gone of ['srt_air', 'enc_air', 'aenc_air']) expect(bareIds).not.toContain(gone);
    expect(bare.elements).toEqual([]);
    expect(bare.links.some((l) => l.from.startsWith('q_air') || l.to.startsWith('q_air') || l.to.startsWith('srt_air'))).toBe(false);
    expect(bareIds).toEqual(expect.arrayContaining(['whep_pgm', 'enc_pgm', 'whep_prv', 'enc_prv', 'whep_strip', 'enc_strip']));
    expect(bare.links).toEqual(expect.arrayContaining([{ from: 'sw:pgm_out', to: 'enc_pgm:video_in' }]));
  });
  it('names its groups and endpoints so that two replays never share one', () => {
    expect(replayGroupOf('a')).not.toBe(replayGroupOf('b'));
    expect(endpointOf('g-aaaaaaaa', 'pgm')).not.toBe(endpointOf('g-bbbbbbbb', 'pgm'));
  });
  it('names its ids with the suffix, and the suffix comes off again', () => {
    expect(prvGroupOf('rs-1')).toBe('rs-1-prv');
    expect(isPrvGroup('rs-1-prv')).toBe(true);
    expect(isPrvGroup('rs-1')).toBe(false);
    expect(baseGroupOf('rs-1-prv')).toBe('rs-1');
    expect(baseGroupOf('rs-1')).toBe('rs-1');
  });
});

describe('the cameras\' audio tracks on the program output (#268)', () => {
  const req = { groupId: 'g-1', name: 'R', srtUri: 'srt://127.0.0.1:5031?mode=caller', members: [{ streamId: 'abc', label: 'A' }, { streamId: 'def', label: 'B' }] };
  type Flow = ReturnType<typeof buildReplayFlow>;
  const flow = buildReplayFlow({ ...req, audioTracks: 3 }, osc('tams.test'));
  const links = (f: Flow) => f.links.map((l) => `${l.from}>${l.to}`);
  const props = (f: Flow, id: string) => f.blocks.find((b) => b['id'] === id)!['properties'] as Record<string, unknown>;

  it('asks every player, the switcher and the SRT output for that many tracks', () => {
    for (const id of ['cama1', 'cama2', 'camb1', 'camb2', 'clipa', 'clipb', 'sw']) expect(props(flow, id)['audio_out_tracks']).toBe(3);
    expect(props(flow, 'srt_air')['num_audio_tracks']).toBe(3);
  });
  it('links each player\'s summed pad and then its tracks, in order, into its switcher input', () => {
    for (const [id, input] of [['cama1', 0], ['cama2', 1], ['camb1', 2], ['camb2', 3], ['clipa', 4], ['clipb', 5]] as const) {
      expect(links(flow).filter((l) => l.startsWith(`${id}:audio_out`))).toEqual([
        `${id}:audio_out>sw:audio_in_${input}`,
        ...[0, 1, 2].map((k) => `${id}:audio_out_${k}>sw:audio_in_${input}_${k}`),
      ]);
    }
  });
  it('sends each track through an AAC encoder of its own to the SRT track of the same number, and not the mix', () => {
    const encoders = flow.blocks.filter((b) => b['block_definition_id'] === 'builtin.audioenc' && (b['properties'] as Record<string, unknown>)['codec'] === 'aac');
    expect(encoders.map((b) => b['id'])).toEqual(['aenc_air_0', 'aenc_air_1', 'aenc_air_2']);
    expect(links(flow).filter((l) => l.includes('aenc_air'))).toEqual([0, 1, 2].flatMap((k) => [`meter_pgm_${k}:audio_out>aenc_air_${k}:audio_in`, `aenc_air_${k}:encoded_out>srt_air:audio_in_${k}`]));
    const targets = flow.links.map((l) => l.to);
    expect(new Set(targets).size).toBe(targets.length);
  });
  it('gives both browser outputs each track apart, an Opus encoder per track, from its meter, and not the mix (#272)', () => {
    for (const screen of ['pgm', 'prv']) {
      expect(props(flow, `whep_${screen}`)['num_audio_tracks']).toBe(3);
      expect(links(flow).filter((l) => l.includes(`>whep_${screen}:audio`))).toEqual(['audio_in', 'audio_in_1', 'audio_in_2'].map((pad, k) => `aenc_${screen}_${k}:encoded_out>whep_${screen}:${pad}`));
      for (const k of [0, 1, 2]) {
        expect(links(flow)).toContain(`meter_${screen}_${k}:audio_out>aenc_${screen}_${k}:audio_in`);
        expect(props(flow, `aenc_${screen}_${k}`)).toEqual({ codec: 'opus' });
      }
      // The mix is still metered, and its meter's output is not left open.
      expect(links(flow)).toEqual(expect.arrayContaining([`sw:audio_${screen}_out>meter_${screen}:audio_in`, `meter_${screen}:audio_out>end_meter_${screen}:sink`]));
    }
  });
  it('puts one meter on each track pad of both buses (#271), and ends only the two mix meters', () => {
    const meters = (f: Flow) => f.blocks.filter((b) => b['block_definition_id'] === 'builtin.meter').map((b) => b['id'] as string).sort();
    expect(meters(flow)).toEqual(['meter_pgm', 'meter_pgm_0', 'meter_pgm_1', 'meter_pgm_2', 'meter_prv', 'meter_prv_0', 'meter_prv_1', 'meter_prv_2']);
    expect(links(flow)).toEqual(expect.arrayContaining([0, 1, 2].flatMap((k) => [`sw:audio_pgm_out_${k}>meter_pgm_${k}:audio_in`, `sw:audio_prv_out_${k}>meter_prv_${k}:audio_in`])));
    const bare = buildReplayFlow({ ...req, srtUri: undefined, audioTracks: 2 }, osc('tams.test'));
    expect(bare.elements.map((e) => e['id'])).toEqual(['end_meter_pgm', 'end_meter_prv']);
  });
  it('is the flow of one mix when there are no tracks to carry', () => {
    const without = buildReplayFlow(req, osc('tams.test'));
    const none = buildReplayFlow({ ...req, audioTracks: 0 }, osc('tams.test'));
    expect({ ...none, id: '' }).toEqual({ ...without, id: '' });
    expect(JSON.stringify(none)).not.toContain('audio_out_tracks');
  });

  /** A store whose camera `cam-<n>` has `counts[n]` audio channels; a camera with no count cannot be read. */
  const store = (counts: number[]) => ({
    isOsc: false, authMode: 'static', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}`,
    get: async (path: string) => {
      const n = counts[Number(/cam-(\d+)/.exec(path)![1])];
      if (n === undefined) throw new Error('gone');
      return { flow_collection: [{ id: 'v', role: 'video' }, ...Array.from({ length: n }, (_, k) => ({ id: `a${k}`, role: `audio-${k}`, container_mapping: { audio_track: k } }))] };
    },
  }) as unknown as TamsClient;
  const switcher = [...CURRENT_SWITCHER_PROPERTIES, 'audio_out_tracks'];
  const start = async (counts: number[], strom: { features?: string[]; switcherProperties?: string[] } = {}, cameras = counts.length) => {
    const mock = new MockStrom({ features: ['audio_out_tracks'], switcherProperties: switcher, ...strom });
    const url = await mock.listen();
    const logs: string[] = [];
    try {
      const services = { strom: new StromClient({ url, key: undefined }), tams: store(counts) } as never;
      const members = Array.from({ length: cameras }, (_, i) => ({ streamId: `cam-${i}`, label: `C${i + 1}` }));
      await startReplayFlow(services, { groupId: 's1', name: 'Cup', srtUri: req.srtUri, members, timing: { timeoutMs: 2000, pollMs: 5 } }, (m) => logs.push(m));
      return { created: mock.createdFlows[0] as Flow, logs };
    } finally {
      await mock.close();
    }
  };
  const tracksOf = (f: Flow) => ({ player: props(f, 'cama1')['audio_out_tracks'], sw: props(f, 'sw')['audio_out_tracks'], srt: props(f, 'srt_air')['num_audio_tracks'] });
  const oneMix = (f: Flow) => {
    expect(tracksOf(f)).toEqual({ player: undefined, sw: undefined, srt: 1 });
    expect(links(f)).toEqual(expect.arrayContaining(['meter_pgm:audio_out>aenc_air:audio_in', 'aenc_air:encoded_out>srt_air:audio_in_0']));
    expect(JSON.stringify(f)).not.toContain('audio_out_tracks');
    expect(f.blocks.filter((b) => b['block_definition_id'] === 'builtin.meter').map((b) => b['id'])).toEqual(['meter_pgm', 'meter_prv']);
  };

  it('takes the highest channel count among the cameras', async () => {
    expect(tracksOf((await start([4, 3, 4])).created)).toEqual({ player: 4, sw: 4, srt: 4 });
    expect(tracksOf((await start([2, 5])).created)).toEqual({ player: 5, sw: 5, srt: 5 });
  });
  it('carries at most 8 tracks', async () => {
    const { created } = await start([12, 2]);
    expect(tracksOf(created)).toEqual({ player: 8, sw: 8, srt: 8 });
    expect(created.blocks.filter((b) => /^meter_(pgm|prv)_\d$/.test(b['id'] as string))).toHaveLength(16);
  });
  it('builds the one mix on a Strom without the feature, or whose switcher cannot carry tracks', async () => {
    oneMix((await start([4, 3], { features: ['source_switch', 'cue_next', 'audio_tracks'] })).created);
    oneMix((await start([4, 3], { switcherProperties: CURRENT_SWITCHER_PROPERTIES })).created);
  });
  it('builds the one mix when no camera has audio', async () => {
    oneMix((await start([0, 0])).created);
  });
  it('counts the cameras it can read, and says which it could not', async () => {
    const some = await start([2], {}, 2);
    expect(tracksOf(some.created)).toEqual({ player: 2, sw: 2, srt: 2 });
    expect(some.logs.join()).toContain('cam-1');
    oneMix((await start([], {}, 2)).created);
  });
});

describe('without a store or a Strom', () => {
  it('answers 503 instead of failing', async () => {
    const app = await buildServer(base, db, {});
    expect((await app.inject('/api/v1/streams')).statusCode).toBe(503);
    expect((await app.inject('/api/v1/groups/g-1/playback')).statusCode).toBe(503);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/groups/g-1/playback' })).statusCode).toBe(503);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/groups/g-1/playback/program', payload: { source: 0 } })).statusCode).toBe(503);
  });
});

describe('a replay started before sources had their own video', () => {
  it('is reported as outdated, with no strip to show', async () => {
    const flows = { flows: [{ id: 'f1', gst_state: 'Playing', blocks: [
      { id: 'cam1', block_definition_id: 'builtin.media_player', name: 'A', properties: { group: 'studio-g-1' } },
      { id: 'whep_pgm', block_definition_id: 'builtin.whep_output', properties: {} },
      { id: 'srt_air', block_definition_id: 'builtin.mpegtssrt_output', properties: { srt_uri: 'srt://127.0.0.1:5030?mode=caller' } },
    ] }] };
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => new Response(JSON.stringify(String(url).endsWith('/state') ? { program_input: 0, preview_input: 1 } : flows), { status: 200 })) as unknown as typeof fetch;
    try {
      const app = await buildServer(base, db, { strom: new StromClient({ url: 'http://strom.test', key: undefined }) });
      const body = (await app.inject('/api/v1/groups/g-1/playback')).json();
      expect(body.outdated).toBe(true);
      expect(body.liveMarginMs).toBeNull();
      expect(body.strip).toBeNull();
      expect(body.srtUri).toBe('srt://127.0.0.1:5030?mode=caller');
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe('the live margin in the status', () => {
  it('is the margin the replay was built with (the clip players\' live_margin_ms), not the backend default', async () => {
    const flows = { flows: [{ id: 'f1', gst_state: 'Playing', blocks: [
      { id: 'cama1', block_definition_id: 'builtin.media_player', name: 'A', properties: { group: 'studio-g-1' } },
      { id: 'clipa', block_definition_id: 'builtin.media_player', name: 'Clip', properties: { group: 'studio-g-1-a', live_margin_ms: 1500 } },
    ] }] };
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => new Response(JSON.stringify(String(url).endsWith('/state') ? { program_input: 0, preview_input: 1 } : flows), { status: 200 })) as unknown as typeof fetch;
    try {
      const app = await buildServer(base, db, { strom: new StromClient({ url: 'http://strom.test', key: undefined }), liveMarginMs: 2000 });
      const body = (await app.inject('/api/v1/groups/g-1/playback')).json();
      expect(body.liveMarginMs).toBe(1500);
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe('a replay that has source videos but no program video', () => {
  it('is outdated too, since it could not show its program', async () => {
    const flows = { flows: [{ id: 'f1', blocks: [
      { id: 'cam1', block_definition_id: 'builtin.media_player', name: 'A', properties: { group: 'studio-g-1' } },
      { id: 'whep_cam1', block_definition_id: 'builtin.whep_output', properties: {} },
    ] }] };
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => new Response(JSON.stringify(String(url).endsWith('/state') ? { program_input: 0, preview_input: 1 } : flows), { status: 200 })) as unknown as typeof fetch;
    try {
      const app = await buildServer(base, db, { strom: new StromClient({ url: 'http://strom.test', key: undefined }) });
      const body = (await app.inject('/api/v1/groups/g-1/playback')).json();
      expect(body.outdated).toBe(true);
      expect(body.sources).toHaveLength(1);
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe('the strip and the program video in the status', () => {
  const layout = { width: 960, height: 270, columns: 2, rows: 1, tiles: [{ input: 0, x: 0, y: 0, width: 480, height: 270 }, { input: 1, x: 480, y: 0, width: 480, height: 270 }] };
  const player = (id: string, name: string, group: string) => ({ id, block_definition_id: 'builtin.media_player', name, properties: { group } });
  const blk = (id: string, def: string, properties: Record<string, unknown> = {}) => ({ id, block_definition_id: def, properties });
  // Two cameras per group: the switcher's inputs are cama1 0, cama2 1, camb1 2, camb2 3, clipa 4, clipb 5.
  const current = [
    player('cama1', 'A', 'studio-g-1'), player('cama2', 'B', 'studio-g-1'), player('clipa', 'Clip', 'studio-g-1-a'),
    player('camb1', 'A', 'studio-g-1-prv'), player('camb2', 'B', 'studio-g-1-prv'), player('clipb', 'Clip', 'studio-g-1-prv-a'),
    blk('sw', 'builtin.strip_switcher', { buses: 2, strip_sets: 2, num_inputs: 6, strip_inputs: 2 }), blk('enc_strip', 'builtin.videoenc'),
    blk('whep_strip', 'builtin.whep_output'), blk('whep_pgm', 'builtin.whep_output'), blk('whep_prv', 'builtin.whep_output'),
  ];
  const status = async (b: object[], id = 'g-1', onAir?: 'a' | 'b', sw = { program: 1, preview: 3, strip_set: 0 }) => {
    const flows = { flows: [{ id: 'f1', blocks: b }] };
    const real = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const u = String(url);
      asked.push(u);
      return new Response(JSON.stringify(u.endsWith('/strip-layout') ? layout : u.endsWith('/properties') ? { block_id: 'sw', properties: sw } : flows), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const docs = { config: { db: 'test' }, get: async () => ({ _id: 'g-1', type: 'replay-set', ...(onAir ? { onAir } : {}) }) };
      const app = await buildServer(base, onAir ? ({ server: { db: { get: async () => ({}) } }, docs } as unknown as Db) : db, { strom: new StromClient({ url: 'http://strom.test', key: undefined }) });
      return { body: (await app.inject(`/api/v1/groups/${id}/playback`)).json(), asked };
    } finally {
      globalThis.fetch = real;
    }
  };
  it('says how many audio tracks a screen\'s video carries apart, 0 for one mix (#272)', async () => {
    expect((await status(current)).body.audioTracks).toBe(0);
    const apart = [...current, blk('aenc_pgm_0', 'builtin.audioenc'), blk('aenc_pgm_1', 'builtin.audioenc'), blk('aenc_prv_0', 'builtin.audioenc'), blk('aenc_prv_1', 'builtin.audioenc')];
    expect((await status(apart)).body.audioTracks).toBe(2);
    expect((await status(apart, 'g-1-prv')).body.audioTracks).toBe(2);
  });
  it('returns the one strip video, where each camera is in it, and the program video, through the Strom proxy', async () => {
    const { body } = await status(current);
    expect(body.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'pgm')}`);
    expect(body.strip).toEqual({ path: `/api/v1/strom/whep/${endpointOf('g-1', 'strip')}`, width: 960, height: 270, tiles: [{ index: 0, x: 0, y: 0, width: 480, height: 270 }, { index: 1, x: 480, y: 0, width: 480, height: 270 }] });
    expect(body.strips).toBeUndefined();
    expect(body).toMatchObject({ onAir: 'a', side: 'a', group: 'studio-g-1' });
    expect(body.sources).toEqual([{ index: 0, label: 'A' }, { index: 1, label: 'B' }]);
    expect(body.clipPlayers).toEqual([{ player: 'a', index: 2, label: 'Clip' }]);
    // The PGM screen's program is the switcher's `program` (input 1 = camera 2 of group a).
    expect(body.mixer).toEqual({ program: 1 });
    expect(body.outdated).toBe(false);
  });
  it('answers the PRV screen with the preview bus: `preview` mapped back by the offset of the group, and the same strip path', async () => {
    const { body, asked } = await status(current, 'g-1-prv');
    expect(body.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'prv')}`);
    expect(body.strip.path).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'strip')}`);
    expect(body).toMatchObject({ onAir: 'a', side: 'b', group: 'studio-g-1-prv' });
    expect(body.mixer).toEqual({ program: 1 }); // input 3 is group b's camera 2
    expect(asked.some((u) => u.endsWith('/blocks/sw/properties'))).toBe(true);
    expect(asked.some((u) => /\/blocks\/(ssa|ssb|busP|busV)\//.test(u))).toBe(false);
  });
  it('maps a clip player on the bus back to the group\'s clip input', async () => {
    expect((await status(current, 'g-1', 'a', { program: 4, preview: 5, strip_set: 0 })).body.mixer).toEqual({ program: 2 });
    expect((await status(current, 'g-1-prv', 'a', { program: 4, preview: 5, strip_set: 0 })).body.mixer).toEqual({ program: 2 });
  });
  it('swaps what the screens show when group b is on air, and keeps the program and preview videos where they are', async () => {
    const sw = { program: 3, preview: 0, strip_set: 1 };
    const pgm = (await status(current, 'g-1', 'b', sw)).body;
    const prv = (await status(current, 'g-1-prv', 'b', sw)).body;
    expect(pgm).toMatchObject({ onAir: 'b', side: 'b', group: 'studio-g-1-prv', mixer: { program: 1 } });
    expect(pgm.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'pgm')}`);
    expect(prv).toMatchObject({ onAir: 'b', side: 'a', group: 'studio-g-1', mixer: { program: 0 } });
    expect(prv.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'prv')}`);
    expect(pgm.strip.path).toBe(prv.strip.path);
  });
  it('reports null when the bus shows an input of the other group', async () => {
    expect((await status(current, 'g-1-prv', 'a', { program: 0, preview: 0, strip_set: 0 })).body.mixer).toEqual({ program: null });
  });
  it('reports a flow from before the strip switcher (one WHEP video per camera) as outdated', async () => {
    const { body } = await status([
      player('cam1', 'A', 'studio-g-1'),
      blk('whep_cam1', 'builtin.whep_output'),
      blk('whep_pgm', 'builtin.whep_output'),
    ]);
    expect(body.outdated).toBe(true);
    expect(body.strip).toBeNull();
  });
  it('reports a replay of two flows (ADR-0013) as outdated: one `ss` and no `sw`, and its PRV flow is outdated too', async () => {
    const old = [player('cam1', 'A', 'studio-g-1'), player('clipA', 'Clip', 'studio-g-1-a'), blk('ss', 'builtin.strip_switcher'), blk('whep_strip', 'builtin.whep_output'), blk('whep_pgm', 'builtin.whep_output')];
    expect((await status(old)).body).toMatchObject({ running: true, outdated: true, strip: null });
    const oldPrv = [player('cam1', 'A', 'studio-g-1-prv'), blk('ss', 'builtin.strip_switcher'), blk('whep_strip', 'builtin.whep_output'), blk('whep_pgm', 'builtin.whep_output')];
    expect((await status(oldPrv, 'g-1-prv')).body).toMatchObject({ running: true, outdated: true });
  });
  it('reports the first one-flow layout (ssa, ssb, busP, busV) as outdated, and reads none of its switchers', async () => {
    const first = [
      player('cama1', 'A', 'studio-g-1'), player('clipa', 'Clip', 'studio-g-1-a'), player('camb1', 'A', 'studio-g-1-prv'), player('clipb', 'Clip', 'studio-g-1-prv-a'),
      ...['ssa', 'ssb', 'busP', 'busV'].map((id) => blk(id, 'builtin.strip_switcher')),
      ...['whep_strip_a', 'whep_strip_b', 'whep_pgm', 'whep_prv'].map((id) => blk(id, 'builtin.whep_output')),
    ];
    const { body, asked } = await status(first);
    expect(body).toMatchObject({ running: true, outdated: true, strip: null, mixer: { program: null } });
    expect(asked.some((u) => u.includes('/blocks/'))).toBe(false);
  });
  it('reports an earlier one-flow `sw` (one strip set, or not 2N+2 inputs) as outdated, so no strip move fails with a 502', async () => {
    for (const props of [{ buses: 2, strip_sets: 1, num_inputs: 6 }, { buses: 2, strip_sets: 2, num_inputs: 4 }, { buses: 2, strip_sets: 2 }]) {
      const odd = current.map((b) => (b.id === 'sw' ? blk('sw', 'builtin.strip_switcher', props) : b));
      expect((await status(odd)).body).toMatchObject({ running: true, outdated: true });
    }
  });
  it('reports a `sw` without two buses as outdated', async () => {
    const odd = current.map((b) => (b.id === 'sw' ? blk('sw', 'builtin.strip_switcher', { buses: '1' }) : b));
    expect((await status(odd)).body.outdated).toBe(true);
  });
  it('reports a flow without a program WHEP video as outdated', async () => {
    expect((await status(current.filter((b) => (b as { id: string }).id !== 'whep_pgm'))).body.outdated).toBe(true);
  });
});

describe('the groups that are running', () => {
  const cam = (id: string, group: string) => ({ id, block_definition_id: 'builtin.media_player', properties: { group } });
  it('lists each replay once, from the camera players of its flow, and leaves clip players, group b, old PRV flows and other flows out', async () => {
    const strom = new StromClient({ url: 'http://strom.test', key: undefined });
    const real = globalThis.fetch;
    const flows = [
      { id: 'f1', blocks: [cam('cama1', 'studio-rs-1'), cam('cama2', 'studio-rs-1'), cam('clipa', 'studio-rs-1-a'), cam('camb1', 'studio-rs-1-prv'), cam('camb2', 'studio-rs-1-prv'), cam('clipb', 'studio-rs-1-prv-a')] },
      { id: 'f2', blocks: [cam('cam1', 'studio-rs-2')] },
      { id: 'f2p', blocks: [cam('cam1', 'studio-rs-2-prv'), cam('clipA', 'studio-rs-2-prv-a')] }, // a PRV flow from before ADR-0019
      { id: 'f3', blocks: [{ id: 'mixer', block_definition_id: 'builtin.vision_mixer', properties: {} }] },
    ];
    globalThis.fetch = (async () => new Response(JSON.stringify({ flows }), { status: 200 })) as unknown as typeof fetch;
    try {
      const app = await buildServer(base, db, { strom });
      expect((await app.inject('/api/v1/playback/running')).json()).toEqual({ groups: ['rs-1', 'rs-2'] });
    } finally {
      globalThis.fetch = real;
    }
  });
  it('answers 503 without a Strom', async () => {
    const app = await buildServer(base, db, {});
    expect((await app.inject('/api/v1/playback/running')).statusCode).toBe(503);
  });
});

describe('playback with a Strom', () => {
  it('reports a group with no flow as stopped, and sends the Strom key', async () => {
    const seen: (Record<string, string> | undefined)[] = [];
    const strom = new StromClient({ url: 'http://strom.test', key: 'secret' });
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers);
      return new Response(JSON.stringify({ flows: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const app = await buildServer(base, db, { strom });
      const res = await app.inject('/api/v1/groups/g-1/playback');
      expect(res.json()).toEqual({ running: false });
      expect(seen[0]?.['authorization']).toBe('Bearer secret');
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe('goLiveWhenReady', () => {
  /** A Strom that answers each state request from a script, and records the commands it is sent. */
  const fakeStrom = (states: { ok: boolean; body: Record<string, unknown> }[]) => {
    const commands: unknown[] = [];
    let i = 0;
    const strom = {
      request: async (path: string, init?: { json?: unknown }) => {
        if (path.endsWith('/command')) {
          commands.push(init?.json);
          return { ok: true, status: 200, body: {} };
        }
        return { status: 200, ...(states[Math.min(i++, states.length - 1)] as object) };
      },
    } as unknown as StromClient;
    return { strom, commands };
  };
  const opts = { everyMs: 0, timeoutMs: 1000, marginMs: 800 };

  it('waits for the live edge, then sends live once', async () => {
    const { strom, commands } = fakeStrom([
      { ok: false, body: {} },
      { ok: true, body: { speed: 0 } },
      { ok: true, body: { speed: 0, live_edge: { frame: 1 } } },
    ]);
    expect(await goLiveWhenReady(strom, 'f1', 'studio-g-1', opts)).toBe('sent');
    expect(commands).toEqual([{ cmd: 'live', margin_ms: 800 }]);
  });
  it('sends live without a margin when none is set (Strom keeps its own)', async () => {
    const { strom, commands } = fakeStrom([{ ok: true, body: { speed: 0, live_edge: { frame: 1 } } }]);
    expect(await goLiveWhenReady(strom, 'f1', 'studio-g-1', { everyMs: 0, timeoutMs: 1000 })).toBe('sent');
    expect(commands).toEqual([{ cmd: 'live' }]);
  });
  it('reads the live edge and speed from the typed state of the deployed Strom', async () => {
    const { strom, commands } = fakeStrom([
      { ok: true, body: { ready: 'warming', range: { start: { t: '1' }, live_edge: null }, motion: { speed: 0 } } },
      { ok: true, body: { ready: 'ready', range: { start: { t: '1' }, live_edge: { t: '9' } }, motion: { speed: 0, live: false } } },
    ]);
    expect(await goLiveWhenReady(strom, 'f1', 'studio-g-1', opts)).toBe('sent');
    expect(commands).toEqual([{ cmd: 'live', margin_ms: 800 }]);
  });
  it('leaves a typed-state group alone that is already moving', async () => {
    const { strom, commands } = fakeStrom([{ ok: true, body: { range: { live_edge: { t: '9' } }, motion: { speed: 0.56 } } }]);
    expect(await goLiveWhenReady(strom, 'f1', 'studio-g-1', opts)).toBe('already-moving');
    expect(commands).toEqual([]);
  });
  it('leaves a group alone that is already moving', async () => {
    const { strom, commands } = fakeStrom([{ ok: true, body: { speed: 1, live_edge: { frame: 1 } } }]);
    expect(await goLiveWhenReady(strom, 'f1', 'studio-g-1', opts)).toBe('already-moving');
    expect(commands).toEqual([]);
  });
  it('gives up when the group never becomes ready', async () => {
    const { strom, commands } = fakeStrom([{ ok: false, body: {} }]);
    expect(await goLiveWhenReady(strom, 'f1', 'studio-g-1', { ...opts, timeoutMs: 30 })).toBe('timeout');
    expect(commands).toEqual([]);
  });
});

describe('the sign-in address', () => {
  it('sends the page on to the Studio, with no API key needed', async () => {
    const app = await buildServer({ ...base, apiKey: 'secret' }, db);
    const res = await app.inject('/api/v1/signin');
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');
  });
});
