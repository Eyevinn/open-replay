import { describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { baseGroupOf, buildReplayFlow, endpointOf, isPrvGroup, prvGroupOf, replayGroupOf, stripColumns } from '../lib/replay-flow.js';
import { parseTimerange } from '../lib/streams.js';
import { StromClient } from '../lib/strom.js';
import { goLiveWhenReady } from '../lib/replay-live.js';
import { buildServer } from '../server.js';

import { TamsClient } from '../lib/tams.js';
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

describe('buildReplayFlow (ADR-0016: one flow, two groups, two buses)', () => {
  const members = [{ streamId: 'abc', label: 'Cam 1' }, { streamId: 'def', label: 'Cam 2' }];
  const req = { groupId: 'g-5696da24', name: 'Second replay', srtUri: 'srt://127.0.0.1:5031?mode=caller', members };
  const flow = buildReplayFlow(req, osc('tams.example'));
  const byId = (id: string) => flow.blocks.find((b) => b['id'] === id)!;
  const props = (id: string) => byId(id)['properties'] as Record<string, unknown>;
  const links = flow.links.map((l) => `${l.from}>${l.to}`);
  const ids = flow.blocks.map((b) => String(b['id']));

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
    for (const p of players) expect(props(String(p['id']))).toMatchObject({ output_framerate: '25/1', audio: true });
  });
  it('gives each group a strip switcher with the cameras in the strip and the clip player on program only', () => {
    for (const g of ['a', 'b']) {
      expect(byId(`ss${g}`)['block_definition_id']).toBe('builtin.strip_switcher');
      expect(props(`ss${g}`)).toMatchObject({ num_inputs: 3, strip_inputs: 2, columns: 2, program: 0, audio: true });
      expect(links).toEqual(expect.arrayContaining([
        `cam${g}1:video_out>ss${g}:video_in_0`, `cam${g}2:video_out>ss${g}:video_in_1`, `clip${g}:video_out>ss${g}:video_in_2`,
        `cam${g}1:audio_out>ss${g}:audio_in_0`, `clip${g}:audio_out>ss${g}:audio_in_2`,
        // One strip encode and WHEP per group, not per camera.
        `ss${g}:strip_out>enc_strip_${g}:video_in`, `enc_strip_${g}:encoded_out>whep_strip_${g}:video_in`,
      ]));
    }
    expect(ids.filter((id) => id.startsWith('whep_'))).toEqual(['whep_strip_a', 'whep_strip_b', 'whep_pgm', 'whep_prv']);
    expect(ids.some((id) => id.startsWith('enc_cam') || id.includes('whep_clip'))).toBe(false);
    expect(flow.blocks.some((b) => b['block_definition_id'] === 'builtin.vision_mixer')).toBe(false);
  });
  it('has two final switches with two inputs each, and both groups\' program and audio into both', () => {
    for (const bus of ['busP', 'busV']) {
      expect(byId(bus)['block_definition_id']).toBe('builtin.strip_switcher');
      expect(props(bus)).toMatchObject({ num_inputs: 2, audio: true, pgm_resolution: '1280x720', pgm_framerate: '25/1' });
      expect(links).toEqual(expect.arrayContaining([
        `ssa:pgm_out>${bus}:video_in_0`, `ssb:pgm_out>${bus}:video_in_1`, `ssa:audio_pgm_out>${bus}:audio_in_0`, `ssb:audio_pgm_out>${bus}:audio_in_1`,
      ]));
      // The strip of a bus is not used.
      expect(links.some((l) => l.startsWith(`${bus}:strip_out`))).toBe(false);
    }
    // Every pad is linked once: no two links into one pad.
    const targets = flow.links.map((l) => l.to);
    expect(new Set(targets).size).toBe(targets.length);
  });
  it('starts busP on group a and busV on group b, or the other way round when group b is on air', () => {
    expect([props('busP')['program'], props('busV')['program']]).toEqual([0, 1]);
    const b = buildReplayFlow({ ...req, onAir: 'b' }, osc('tams.example'));
    const program = (id: string) => (b.blocks.find((x) => x['id'] === id)!['properties'] as Record<string, unknown>)['program'];
    expect([program('busP'), program('busV')]).toEqual([1, 0]);
  });
  it('feeds the program encoder, WHEP and SRT from busP, and the preview encoder and WHEP from busV', () => {
    expect(links).toEqual(expect.arrayContaining([
      'busP:pgm_out>enc_pgm:video_in', 'enc_pgm:encoded_out>whep_pgm:video_in', 'busP:pgm_out>q_air:sink', 'q_air:src>enc_air:video_in', 'enc_air:encoded_out>srt_air:video_in',
      'busV:pgm_out>enc_prv:video_in', 'enc_prv:encoded_out>whep_prv:video_in',
    ]));
    expect(links.some((l) => l.startsWith('busV:pgm_out>') && /q_air|enc_air|enc_pgm/.test(l))).toBe(false);
    expect(props('whep_pgm')['endpoint_id']).toBe(endpointOf('g-5696da24', 'pgm'));
    expect(props('whep_prv')['endpoint_id']).toBe(endpointOf('g-5696da24', 'prv'));
    expect(props('whep_strip_a')['endpoint_id']).toBe(endpointOf('g-5696da24', 'strip-a'));
    expect(props('whep_strip_b')['endpoint_id']).toBe(endpointOf('g-5696da24', 'strip-b'));
    // All four are different, and the endpoint ids do not depend on which suffix of the replay id was used.
    expect(new Set(['pgm', 'prv', 'strip-a', 'strip-b'].map((k) => endpointOf('g-5696da24', k as 'pgm'))).size).toBe(4);
    expect(endpointOf('g-5696da24-prv', 'pgm')).toBe(endpointOf('g-5696da24', 'pgm'));
  });
  it('carries the audio of each bus out of its audio out, through its level meter, to its own encoders (ADR-0015)', () => {
    expect(links).toEqual(expect.arrayContaining([
      'busP:audio_pgm_out>meter_pgm:audio_in', 'meter_pgm:audio_out>aenc_pgm:audio_in', 'aenc_pgm:encoded_out>whep_pgm:audio_in',
      'meter_pgm:audio_out>aenc_air:audio_in', 'aenc_air:encoded_out>srt_air:audio_in_0',
      'busV:audio_pgm_out>meter_prv:audio_in', 'meter_prv:audio_out>aenc_prv:audio_in', 'aenc_prv:encoded_out>whep_prv:audio_in',
    ]));
    for (const m of ['meter_pgm', 'meter_prv']) {
      expect(byId(m)['block_definition_id']).toBe('builtin.meter');
      expect(props(m)['interval']).toBe(50);
    }
    expect(links.some((l) => l.includes('whep_strip') && l.includes('audio'))).toBe(false);
    expect(links.some((l) => /^ss[ab]:audio_pgm_out>(aenc|meter)/.test(l))).toBe(false);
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
    expect(bareIds).toEqual(expect.arrayContaining(['whep_pgm', 'enc_pgm', 'whep_prv', 'enc_prv', 'whep_strip_a', 'whep_strip_b']));
    expect(bare.links).toEqual(expect.arrayContaining([{ from: 'busP:pgm_out', to: 'enc_pgm:video_in' }]));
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
  const blk = (id: string, def: string) => ({ id, block_definition_id: def, properties: {} });
  const current = [
    player('cama1', 'A', 'studio-g-1'), player('clipa', 'Clip', 'studio-g-1-a'),
    player('camb1', 'A', 'studio-g-1-prv'), player('camb2', 'B', 'studio-g-1-prv'), player('clipb', 'Clip', 'studio-g-1-prv-a'),
    blk('ssa', 'builtin.strip_switcher'), blk('ssb', 'builtin.strip_switcher'), blk('busP', 'builtin.strip_switcher'), blk('busV', 'builtin.strip_switcher'),
    blk('whep_strip_a', 'builtin.whep_output'), blk('whep_strip_b', 'builtin.whep_output'), blk('whep_pgm', 'builtin.whep_output'), blk('whep_prv', 'builtin.whep_output'),
  ];
  const status = async (b: object[], id = 'g-1', onAir?: 'a' | 'b') => {
    const flows = { flows: [{ id: 'f1', blocks: b }] };
    const real = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const u = String(url);
      asked.push(u);
      return new Response(JSON.stringify(u.endsWith('/strip-layout') ? layout : u.endsWith('/properties') ? { block_id: 'x', properties: { program: 1 } } : flows), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const docs = { config: { db: 'test' }, get: async () => ({ _id: 'g-1', type: 'replay-set', ...(onAir ? { onAir } : {}) }) };
      const app = await buildServer(base, onAir ? ({ server: { db: { get: async () => ({}) } }, docs } as unknown as Db) : db, { strom: new StromClient({ url: 'http://strom.test', key: undefined }) });
      return { body: (await app.inject(`/api/v1/groups/${id}/playback`)).json(), asked };
    } finally {
      globalThis.fetch = real;
    }
  };
  it('returns the strip video, where each camera is in it, and the program video, through the Strom proxy', async () => {
    const { body } = await status(current);
    expect(body.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'pgm')}`);
    expect(body.strip).toEqual({ path: `/api/v1/strom/whep/${endpointOf('g-1', 'strip-a')}`, width: 960, height: 270, tiles: [{ index: 0, x: 0, y: 0, width: 480, height: 270 }, { index: 1, x: 480, y: 0, width: 480, height: 270 }] });
    expect(body.strips).toEqual({ a: `/api/v1/strom/whep/${endpointOf('g-1', 'strip-a')}`, b: `/api/v1/strom/whep/${endpointOf('g-1', 'strip-b')}` });
    expect(body).toMatchObject({ onAir: 'a', side: 'a', group: 'studio-g-1' });
    expect(body.sources).toEqual([{ index: 0, label: 'A' }]);
    expect(body.clipPlayers).toEqual([{ player: 'a', index: 1, label: 'Clip' }]);
    expect(body.mixer).toEqual({ program: 1 });
    expect(body.outdated).toBe(false);
  });
  it('answers the PRV screen with the preview bus and the other group\'s strip, state and cameras', async () => {
    const { body, asked } = await status(current, 'g-1-prv');
    expect(body.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'prv')}`);
    expect(body.strip.path).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'strip-b')}`);
    expect(body).toMatchObject({ onAir: 'a', side: 'b', group: 'studio-g-1-prv' });
    expect(body.sources).toEqual([{ index: 0, label: 'A' }, { index: 1, label: 'B' }]);
    expect(asked.some((u) => u.endsWith('/blocks/ssb/properties'))).toBe(true);
    expect(asked.some((u) => u.endsWith('/blocks/ssa/properties'))).toBe(false);
  });
  it('swaps what the screens show when group b is on air, and keeps the program and preview videos where they are', async () => {
    const pgm = (await status(current, 'g-1', 'b')).body;
    const prv = (await status(current, 'g-1-prv', 'b')).body;
    expect(pgm).toMatchObject({ onAir: 'b', side: 'b', group: 'studio-g-1-prv' });
    expect(pgm.strip.path).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'strip-b')}`);
    expect(pgm.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'pgm')}`);
    expect(prv).toMatchObject({ onAir: 'b', side: 'a', group: 'studio-g-1' });
    expect(prv.strip.path).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'strip-a')}`);
    expect(prv.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'prv')}`);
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
  it('reports a replay of two flows (ADR-0013) as outdated: one `ss` and no buses, and its PRV flow is outdated too', async () => {
    const old = [player('cam1', 'A', 'studio-g-1'), player('clipA', 'Clip', 'studio-g-1-a'), blk('ss', 'builtin.strip_switcher'), blk('whep_strip', 'builtin.whep_output'), blk('whep_pgm', 'builtin.whep_output')];
    expect((await status(old)).body).toMatchObject({ running: true, outdated: true, strip: null, strips: null });
    const oldPrv = [player('cam1', 'A', 'studio-g-1-prv'), blk('ss', 'builtin.strip_switcher'), blk('whep_strip', 'builtin.whep_output'), blk('whep_pgm', 'builtin.whep_output')];
    expect((await status(oldPrv, 'g-1-prv')).body).toMatchObject({ running: true, outdated: true });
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
      { id: 'f2p', blocks: [cam('cam1', 'studio-rs-2-prv'), cam('clipA', 'studio-rs-2-prv-a')] }, // a PRV flow from before ADR-0016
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
