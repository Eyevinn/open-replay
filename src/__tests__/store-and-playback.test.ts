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
    const props = (c: { authMode: 'osc' | 'static'; sourceOf(id: string): string }) => (buildReplayFlow({ groupId: 'g-1', name: 'R', members, screen: 'pgm' }, c).blocks as { properties: Record<string, unknown> }[]).map((b) => b.properties).filter((p) => p['mode'] === 'timeline');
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

describe('buildReplayFlow', () => {
  const req = { groupId: 'g-5696da24', name: 'Second replay', srtUri: 'srt://127.0.0.1:5031?mode=caller', members: [{ streamId: 'abc', label: 'Cam 1' }, { streamId: 'def', label: 'Cam 2' }] };
  const flow = buildReplayFlow(req, osc('tams.example'));

  it('has a player per stream, all in the group replay group, reading the store', () => {
    const players = flow.blocks.filter((b) => b['block_definition_id'] === 'builtin.media_player' && /^cam\d+$/.test(String(b['id'])));
    expect(players).toHaveLength(2);
    for (const p of players) expect((p['properties'] as Record<string, unknown>)['group']).toBe(replayGroupOf('g-5696da24'));
    expect((players[0]!['properties'] as Record<string, unknown>)['source']).toBe('tams+https://tams.example/flows/abc');
  });
  it('adds one clip player in a group of its own, after the cameras, on the program of the strip switcher only', () => {
    const byId = (id: string) => flow.blocks.find((b) => b['id'] === id)!;
    const props = byId('clipA')['properties'] as Record<string, unknown>;
    expect(props).toMatchObject({ mode: 'timeline', group: 'studio-g-5696da24-a', auth_mode: 'osc', output_framerate: '25/1', source: 'tams+https://tams.example/flows/abc' });
    expect(flow.links).toEqual(expect.arrayContaining([{ from: 'clipA:video_out', to: 'ss:video_in_2' }]));
    expect(flow.blocks.some((b) => b['id'] === 'clipB')).toBe(false);
    // The cameras are in the strip; the clip player is an input after them, so it is not.
    expect(byId('ss')['block_definition_id']).toBe('builtin.strip_switcher');
    expect(byId('ss')['properties']).toMatchObject({ num_inputs: 3, strip_inputs: 2, columns: 2, program: 0 });
  });
  it('does not give the clip player a video of their own: the flow\'s program shows it', () => {
    const ids = flow.blocks.map((b) => b['id']);
    expect(ids).not.toContain('whep_clipA');
    expect(ids).not.toContain('enc_clipA');
  });
  it('has one strip video for all the cameras, not an encode per camera, and no vision mixer', () => {
    const ids = flow.blocks.map((b) => b['id']);
    expect(ids).toEqual(expect.arrayContaining(['whep_strip', 'enc_strip']));
    expect(ids.filter((id) => String(id).startsWith('whep_') || String(id).startsWith('enc_cam'))).toEqual(['whep_pgm', 'whep_strip']);
    expect(flow.blocks.some((b) => b['block_definition_id'] === 'builtin.vision_mixer')).toBe(false);
    expect(flow.links).toEqual(expect.arrayContaining([{ from: 'cam1:video_out', to: 'ss:video_in_0' }, { from: 'cam2:video_out', to: 'ss:video_in_1' }, { from: 'ss:strip_out', to: 'enc_strip:video_in' }, { from: 'enc_strip:encoded_out', to: 'whep_strip:video_in' }]));
  });
  it('lays 4 cameras in one row, 5 to 8 in two rows of 4, and 9 or 10 in two rows of 5', () => {
    expect([1, 2, 4, 5, 8, 9, 10].map(stripColumns)).toEqual([1, 2, 4, 4, 4, 5, 5]);
  });
  it('has no preview mixer: PGM and PRV are two flows (ADR-0013)', () => {
    const ids = flow.blocks.map((b) => b['id']);
    for (const gone of ['pvw', 'enc_pvw', 'whep_pvw']) expect(ids).not.toContain(gone);
    expect(flow.links.some((l) => l.to.startsWith('pvw') || l.from.startsWith('pvw'))).toBe(false);
  });
  it('has a program WHEP video fed by the program bus, next to the unchanged SRT output', () => {
    const whep = flow.blocks.find((b) => b['id'] === 'whep_pgm')!;
    expect(whep['block_definition_id']).toBe('builtin.whep_output');
    expect((whep['properties'] as Record<string, unknown>)['endpoint_id']).toBe(endpointOf('g-5696da24', 'pgm'));
    expect(endpointOf('g-5696da24', 'pgm')).not.toBe(endpointOf(prvGroupOf('g-5696da24'), 'pgm'));
    expect(flow.links).toEqual(expect.arrayContaining([
      { from: 'ss:pgm_out', to: 'enc_pgm:video_in' }, { from: 'enc_pgm:encoded_out', to: 'whep_pgm:video_in' },
      { from: 'ss:pgm_out', to: 'q_air:sink' }, { from: 'enc_air:encoded_out', to: 'srt_air:video_in' },
    ]));
  });
  it('lets Strom pick hardware encoders when it has them', () => {
    const encoders = flow.blocks.filter((b) => b['block_definition_id'] === 'builtin.videoenc');
    expect(encoders.length).toBeGreaterThan(0);
    for (const e of encoders) expect((e['properties'] as Record<string, unknown>)['encoder_preference']).toBe('auto');
  });
  it('plays every source at the 25 fps the strip switcher runs at', () => {
    for (const p of flow.blocks.filter((b) => b['block_definition_id'] === 'builtin.media_player')) expect((p['properties'] as Record<string, unknown>)['output_framerate']).toBe('25/1');
  });
  it('sends the program to the SRT address', () => {
    const out = flow.blocks.find((b) => b['id'] === 'srt_air')!;
    expect((out['properties'] as Record<string, unknown>)['srt_uri']).toBe(req.srtUri);
  });
  it('has no SRT output, no encoder for it and no queue when no output is given, and keeps the browser videos', () => {
    const bare = buildReplayFlow({ ...req, srtUri: undefined }, osc('tams.test'), 'auto');
    const ids = bare.blocks.map((b) => b['id']);
    expect(ids).not.toContain('srt_air');
    expect(ids).not.toContain('enc_air');
    expect(bare.elements).toEqual([]);
    expect(bare.links.some((l) => l.from.startsWith('q_air') || l.to.startsWith('q_air') || l.to.startsWith('srt_air'))).toBe(false);
    expect(ids).toEqual(expect.arrayContaining(['whep_pgm', 'enc_pgm', 'whep_strip', 'enc_strip']));
    expect(bare.links).toEqual(expect.arrayContaining([{ from: 'ss:pgm_out', to: 'enc_pgm:video_in' }]));
  });
  it('gives two groups different groups and endpoints', () => {
    expect(replayGroupOf('a')).not.toBe(replayGroupOf('b'));
    expect(endpointOf('g-aaaaaaaa', 'pgm')).not.toBe(endpointOf('g-bbbbbbbb', 'pgm'));
  });
});

describe('the PRV flow (ADR-0013)', () => {
  const members = [{ streamId: 'abc', label: 'Cam 1' }, { streamId: 'def', label: 'Cam 2' }];
  const prv = buildReplayFlow({ groupId: prvGroupOf('g-5696da24'), name: 'Second replay', members, screen: 'prv' }, osc('tams.example'));
  const pgm = buildReplayFlow({ groupId: 'g-5696da24', name: 'Second replay', srtUri: 'srt://127.0.0.1:5031?mode=caller', members }, osc('tams.example'));
  it('names its ids with the suffix, and the suffix comes off again', () => {
    expect(prvGroupOf('rs-1')).toBe('rs-1-prv');
    expect(isPrvGroup('rs-1-prv')).toBe(true);
    expect(isPrvGroup('rs-1')).toBe(false);
    expect(baseGroupOf('rs-1-prv')).toBe('rs-1');
    expect(baseGroupOf('rs-1')).toBe('rs-1');
  });
  it('plays the same cameras in a replay group of its own, so scrubbing it never moves PGM', () => {
    const group = (f: typeof pgm) => f.blocks.filter((b) => /^(cam\d+|clipA)$/.test(String(b['id']))).map((b) => (b['properties'] as Record<string, unknown>)['group']);
    expect(group(prv)).toEqual(['studio-g-5696da24-prv', 'studio-g-5696da24-prv', 'studio-g-5696da24-prv-a']);
    expect(group(pgm).some((g) => String(g).includes('-prv'))).toBe(false);
  });
  it('has the same blocks as PGM, no SRT output, and a WHEP output and strip of its own', () => {
    expect(prv.blocks.map((b) => b['id'])).toEqual(pgm.blocks.map((b) => b['id']).filter((id) => id !== 'enc_air' && id !== 'srt_air' && id !== 'aenc_air'));
    expect(prv.blocks.some((b) => b['id'] === 'srt_air')).toBe(false);
    const ep = (f: typeof pgm, id: string) => (f.blocks.find((b) => b['id'] === id)!['properties'] as Record<string, unknown>)['endpoint_id'];
    for (const id of ['whep_pgm', 'whep_strip']) expect(ep(prv, id)).not.toBe(ep(pgm, id));
  });
  it('carries audio on program only: every player into the switcher, out through an audio encoder to WHEP, never the strip', () => {
    const links = (f: typeof pgm) => f.links.map((l) => `${l.from}>${l.to}`);
    for (const f of [pgm, prv]) {
      const l = links(f);
      for (const b of f.blocks.filter((x) => x['block_definition_id'] === 'builtin.media_player')) {
        expect(l.some((x) => x.startsWith(`${b['id']}:audio_out>ss:audio_in_`))).toBe(true);
        expect((b['properties'] as Record<string, unknown>)['audio']).toBe(true);
      }
      expect(l).toContain('ss:audio_pgm_out>meter_pgm:audio_in');
      expect(l).toContain('meter_pgm:audio_out>aenc_pgm:audio_in');
      expect(l).not.toContain('ss:audio_pgm_out>aenc_pgm:audio_in');
      const meter = f.blocks.find((b) => b['id'] === 'meter_pgm')!;
      expect(meter['block_definition_id']).toBe('builtin.meter');
      expect((meter['properties'] as Record<string, unknown>)['interval']).toBe(50);
      expect(l).toContain('aenc_pgm:encoded_out>whep_pgm:audio_in');
      expect(l.some((x) => x.includes('whep_strip:audio') || x.includes('enc_strip:audio'))).toBe(false);
    }
    expect(links(pgm)).toContain('aenc_air:encoded_out>srt_air:audio_in_0');
    expect(links(pgm)).toContain('meter_pgm:audio_out>aenc_air:audio_in');
  });
  it('is named after the replay, as PRV', () => {
    expect(prv.name).toBe('Open Replay: Second replay (PRV)');
    expect(pgm.name).toBe('Open Replay: Second replay');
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
  const current = [
    { id: 'cam1', block_definition_id: 'builtin.media_player', name: 'A', properties: { group: 'studio-g-1' } },
    { id: 'clipA', block_definition_id: 'builtin.media_player', name: 'Clip', properties: { group: 'studio-g-1-a' } },
    { id: 'ss', block_definition_id: 'builtin.strip_switcher', properties: {} },
    { id: 'whep_strip', block_definition_id: 'builtin.whep_output', properties: {} },
    { id: 'whep_pgm', block_definition_id: 'builtin.whep_output', properties: {} },
  ];
  const status = async (b: object[]) => {
    const flows = { flows: [{ id: 'f1', blocks: b }] };
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      const u = String(url);
      return new Response(JSON.stringify(u.endsWith('/strip-layout') ? layout : u.endsWith('/properties') ? { block_id: 'ss', properties: { program: 1 } } : flows), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const app = await buildServer(base, db, { strom: new StromClient({ url: 'http://strom.test', key: undefined }) });
      return (await app.inject('/api/v1/groups/g-1/playback')).json();
    } finally {
      globalThis.fetch = real;
    }
  };
  it('returns the strip video, where each camera is in it, and the program video, through the Strom proxy', async () => {
    const body = await status(current);
    expect(body.programPath).toBe(`/api/v1/strom/whep/${endpointOf('g-1', 'pgm')}`);
    expect(body.strip).toEqual({ path: `/api/v1/strom/whep/${endpointOf('g-1', 'strip')}`, width: 960, height: 270, tiles: [{ index: 0, x: 0, y: 0, width: 480, height: 270 }, { index: 1, x: 480, y: 0, width: 480, height: 270 }] });
    expect(body.sources).toEqual([{ index: 0, label: 'A' }]);
    expect(body.clipPlayers).toEqual([{ player: 'a', index: 1, label: 'Clip' }]);
    expect(body.mixer).toEqual({ program: 1 });
    expect(body.outdated).toBe(false);
  });
  it('reports a flow from before the strip switcher (one WHEP video per camera) as outdated', async () => {
    const body = await status([
      { id: 'cam1', block_definition_id: 'builtin.media_player', name: 'A', properties: { group: 'studio-g-1' } },
      { id: 'whep_cam1', block_definition_id: 'builtin.whep_output', properties: {} },
      { id: 'whep_pgm', block_definition_id: 'builtin.whep_output', properties: {} },
    ]);
    expect(body.outdated).toBe(true);
    expect(body.strip).toBeNull();
  });
  it('reports a flow without a program WHEP video as outdated', async () => {
    expect((await status(current.filter((b) => (b as { id: string }).id !== 'whep_pgm'))).outdated).toBe(true);
  });
});

describe('the groups that are running', () => {
  const cam = (id: string, group: string) => ({ id, block_definition_id: 'builtin.media_player', properties: { group } });
  it('lists the group of every PGM flow with camera players in one call, and leaves clip players, PRV flows and other flows out', async () => {
    const strom = new StromClient({ url: 'http://strom.test', key: undefined });
    const real = globalThis.fetch;
    const flows = [
      { id: 'f1', blocks: [cam('cam1', 'studio-rs-1'), cam('cam2', 'studio-rs-1'), cam('clipA', 'studio-rs-1-a')] },
      { id: 'f2', blocks: [cam('cam1', 'studio-rs-2')] },
      { id: 'f2p', blocks: [cam('cam1', 'studio-rs-2-prv'), cam('clipA', 'studio-rs-2-prv-a')] },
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
