import { afterEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { StromClient } from '../lib/strom.js';
import type { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { MockStrom } from './mock-strom.js';

const db = { server: { db: { get: async () => ({}) } }, docs: { config: { db: 'test' } } } as unknown as Db;
const EDGE = 1_800_000_100_000_000_000n;
const sec = (s: number) => (BigInt(s) * 1_000_000_000n).toString();
const AT = sec(1_800_000_040);

let mock: MockStrom;
let mockBase = '';
let app: Awaited<ReturnType<typeof buildServer>>;
const put = (payload: object) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/preview/camera', payload }) as unknown as Promise<{ statusCode: number; json: () => Record<string, any> }>;

async function setup(opts: { clipPlayers?: boolean; features?: string[]; cursor?: { t: string; live: boolean } | null } = {}) {
  mock = new MockStrom({ timeScale: 0.02, ...(opts.features ? { features: opts.features } : {}) });
  mock.addGroup('f1', 'studio-g1');
  if (opts.clipPlayers !== false) {
    mock.addGroup('f1', 'studio-g1-a');
    mock.addGroup('f1', 'studio-g1-b');
  }
  const cursor = opts.cursor === undefined ? { t: AT, live: false } : opts.cursor;
  if (cursor) mock.setRest('studio-g1', cursor.t, cursor.live);
  mockBase = await mock.listen();
  const strom = new StromClient({ url: mockBase, key: undefined });
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, { strom, tams: { host: 'gw.test' } as TamsClient });
}

afterEach(async () => {
  await mock?.close();
});

describe('a camera in PRV at a time of its own (ADR-0007, option A)', () => {
  it("cues clip player B on the camera at the cameras' position, with an Out far past the live edge, and puts it in preview", async () => {
    await setup();
    const res = await put({ source: 0 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ player: 'b', source: 0, at: AT, playing: false });
    const cue = mock.commands.find((c) => c['cmd'] === 'cue')!;
    // The cue spans the whole recording (from `range.start`), and a seek puts the cursor at the cameras' position.
    expect(cue).toMatchObject({ source: 'tams+https://gw.test/flows/cam-flow-1', in: { t: '1' }, end_action: 'freeze', client_ref: 'prv-camera-0' });
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue', 'seek']);
    expect(mock.commands.find((c) => c['cmd'] === 'seek')).toMatchObject({ to: { t: AT } });
    // The Out lies well ahead of the live edge, so play from the past goes on following the recording.
    const out = BigInt((cue['out'] as { t: string }).t);
    expect(out > EDGE + 3_000_000_000_000n).toBe(true);
    expect(mock.commands.some((c) => c['cmd'] === 'play')).toBe(false);
    // One camera, so clip player B is mixer input 2 (after the camera and clip player A): shown in preview.
    expect(mock.mixerCalls).toContain('pvw cut 2');
  });

  it('plays when the cameras are playing a few seconds behind the edge (not flagged live), and stays paused when they are paused', async () => {
    await setup({ cursor: null });
    mock.setRest('studio-g1', AT, false, true);
    expect((await put({ source: 0 })).json().playing).toBe(true);
    expect(mock.commands.find((c) => c['cmd'] === 'play')).toMatchObject({ speed: 1 });
    await mock.close();
    await setup({ cursor: { t: AT, live: false } });
    expect((await put({ source: 0 })).json().playing).toBe(false);
    expect(mock.commands.some((c) => c['cmd'] === 'play')).toBe(false);
  });

  it('plays from there at 1x when the cameras are live, so PRV looks live', async () => {
    await setup({ cursor: { t: AT, live: true } });
    expect((await put({ source: 0 })).json().playing).toBe(true);
    expect(mock.commands.find((c) => c['cmd'] === 'play')).toMatchObject({ speed: 1 });
  });

  it('plays or waits as `play` says, and starts at `at` when it is given', async () => {
    await setup({ cursor: { t: AT, live: true } });
    const at = sec(1_800_000_010);
    const res = await put({ source: 0, at, play: false });
    expect(res.json()).toMatchObject({ at, playing: false });
    expect(mock.commands.find((c) => c['cmd'] === 'seek')).toMatchObject({ to: { t: at } });
    expect(mock.commands.some((c) => c['cmd'] === 'play')).toBe(false);
  });

  it('never starts past what is recorded', async () => {
    await setup();
    const res = await put({ source: 0, at: sec(1_900_000_000) });
    expect(res.json().at).toBe(EDGE.toString());
    expect(mock.commands.find((c) => c['cmd'] === 'seek')).toMatchObject({ to: { t: EDGE.toString() } });
  });

  it('refuses a camera the replay does not have, and says so', async () => {
    await setup();
    const res = await put({ source: 3 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('There is no camera 4.');
    expect(mock.commands).toEqual([]);
  });

  it('asks to wait when the cameras have no position yet', async () => {
    await setup({ cursor: null });
    const res = await put({ source: 0 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/no position/);
  });

  it('is refused for a replay with no clip player B, or a Strom that cannot switch source', async () => {
    await setup({ clipPlayers: false });
    expect((await put({ source: 0 })).statusCode).toBe(409);
    await mock.close();
    await setup({ features: [] });
    const res = await put({ source: 0 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/source_switch/);
  });
});

describe('the status says which camera PRV shows', () => {
  const status = async () => (await app.inject('/api/v1/groups/g1/playback')).json();
  const command = (cmd: object) => fetch(`${mockBase}/api/replay/f1/studio-g1-b/command`, { method: 'POST', body: JSON.stringify(cmd) });

  it('names the camera clip player B plays while it is in preview', async () => {
    await setup();
    expect((await status()).previewCamera).toBeNull(); // PRV is not on B yet
    await put({ source: 0 });
    expect((await status()).previewCamera).toBe(0);
  });

  it('still names the camera after the cue is dropped (a live or a seek out of it), because B still shows it', async () => {
    await setup();
    await put({ source: 0 });
    await command({ cmd: 'uncue' });
    expect((await status()).previewCamera).toBe(0);
  });

  it('does not call a clip on B a camera, even when the clip is from a camera', async () => {
    await setup();
    await put({ source: 0 });
    await command({ cmd: 'cue', source: 'tams+https://gw.test/flows/cam-flow-1', in: { t: '1' }, out: { t: '9' }, end_action: 'freeze', client_ref: 'clip-abc' });
    expect((await status()).previewCamera).toBeNull();
  });
});

describe('a source cut straight to program', () => {
  const program = (source: number) => app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source } }) as unknown as Promise<{ statusCode: number; json: () => Record<string, any> }>;

  it('puts the source on the main mixer and cuts it, and does not touch the preview mixer', async () => {
    await setup();
    const res = await program(2);
    expect(res.statusCode).toBe(200);
    expect(mock.mixerCalls).toEqual(['vm preview 2', 'vm cut 2']);
    expect(res.json().program).toBe(2);
  });

  it('does nothing for the source that is on program already', async () => {
    await setup();
    await program(2);
    mock.mixerCalls.length = 0;
    expect((await program(2)).statusCode).toBe(200);
    expect(mock.mixerCalls).toEqual([]);
  });

  it('leaves the picture in PRV alone, where a Take would swap it', async () => {
    await setup();
    await put({ source: 0 }); // PRV: clip player B on the camera, the preview mixer on B
    const before = mock.mixerCalls.filter((c) => c.startsWith('pvw')).length;
    await program(1);
    expect(mock.mixerCalls.filter((c) => c.startsWith('pvw')).length).toBe(before);
  });

  it('refuses a source the replay does not have', async () => {
    await setup();
    const res = await program(9);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('There is no source 10.');
  });
});


describe('a take hands PRV a clip player, not a raw camera', () => {
  const take = () => app.inject({ method: 'POST', url: '/api/v1/groups/g1/playback/take' }) as unknown as Promise<{ statusCode: number; json: () => Record<string, any> }>;
  const status = async () => (await app.inject({ method: 'GET', url: '/api/v1/groups/g1/playback' })).json() as Record<string, any>;

  it('puts the old program, a camera, on the clip player that is off air, at the cameras\' position', async () => {
    await setup();
    // One camera (input 0), clip player A input 1, clip player B input 2. A source is on air, the camera is in preview.
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 1 } });
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/preview', payload: { source: 0 } });
    mock.commands.length = 0;
    const res = await take();
    expect(res.statusCode).toBe(200);
    // The take sent the camera to program and handed input 1 back; PRV then shows that source, a clip player here, so nothing is cued.
    expect(mock.commands.some((c) => c['cmd'] === 'cue')).toBe(false);
  });

  it('cues the camera on clip player B when a camera goes to preview and A is on program', async () => {
    await setup();
    // A (input 1) is on program; the camera (input 0) is in preview, as after taking a playlist.
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 0 } });
    await app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/preview', payload: { source: 1 } });
    mock.commands.length = 0;
    expect((await take()).statusCode).toBe(200); // program is now input 1 (A); the old program, camera 0, is in preview
    const cue = mock.commands.find((c) => c['cmd'] === 'cue');
    expect(cue).toMatchObject({ source: 'tams+https://gw.test/flows/cam-flow-1', client_ref: 'prv-camera-0' });
    expect((await status()).previewCamera).toBe(0);
    expect(mock.mixerCalls.at(-1)).toBe('pvw cut 2'); // clip player B is input 2
  });
});
