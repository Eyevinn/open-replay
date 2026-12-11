import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { StromClient } from '../lib/strom.js';
import { serialised } from '../lib/take.js';
import type { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';
import { MockStrom } from './mock-strom.js';

/** In-memory nano stand-in that honours the `_rev` rule. */
export function fakeDb(): Db {
  const store = new Map<string, Record<string, unknown>>();
  let n = 0;
  const err = (statusCode: number) => Object.assign(new Error(String(statusCode)), { statusCode });
  const docs = {
    config: { db: 'test' },
    insert: async (doc: Record<string, unknown>) => {
      const cur = store.get(doc['_id'] as string);
      if (cur && cur['_rev'] !== doc['_rev']) throw err(409);
      store.set(doc['_id'] as string, { ...doc, _rev: `${++n}-x` });
      return { ok: true };
    },
    get: async (id: string) => {
      const d = store.get(id);
      if (!d) throw err(404);
      return { ...d };
    },
    find: async () => ({ docs: [] }),
  };
  return { server: { db: { get: async () => ({}) } }, docs } as unknown as Db;
}

let mock: MockStrom;
let db: Db;
let app: Awaited<ReturnType<typeof buildServer>>;
const onAirInDb = async () => ((await (db.docs as any).get('g1')) as { onAir: string }).onAir;

beforeEach(async () => {
  mock = new MockStrom({ timeScale: 0.02 });
  for (const g of ['studio-g1', 'studio-g1-a', 'studio-g1-prv', 'studio-g1-prv-a']) mock.addGroup('f1', g);
  const strom = new StromClient({ url: await mock.listen(), key: undefined });
  db = fakeDb();
  await (db.docs as any).insert({ _id: 'g1', type: 'replay-set', onAir: 'a' });
  app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, { strom, tams: { host: 'gw.test', isOsc: true, authMode: 'osc', sourceOf: (id: string) => `tams+https://gw.test/flows/${id}` } as unknown as TamsClient });
});
afterEach(async () => {
  await mock.close();
});

describe('a cut runs in the replay\'s queue and reads the roles there', () => {
  it('waits for a Take in progress, and goes to the bus the group is on after it', async () => {
    let release!: () => void;
    const holding = serialised('g1', () => new Promise<void>((r) => { release = r; }));
    // The PGM screen's clip player (input 2 local = 1 camera): group a's clip is switcher input 2, group b's is 3.
    const cut = app.inject({ method: 'PUT', url: '/api/v1/groups/g1/playback/program', payload: { source: 1 } });
    await new Promise((r) => setTimeout(r, 80));
    expect(mock.swPatches).toEqual([]); // queued behind the Take: nothing was sent yet
    // The Take lands meanwhile: b is on air.
    mock.sw.program = 1;
    mock.sw.preview = 0;
    await (db.docs as any).insert({ ...(await (db.docs as any).get('g1')), onAir: 'b' });
    release();
    await holding;
    const res = await cut;
    expect(res.statusCode).toBe(200);
    // PGM is group b now: its clip player is input 3, on `program`.
    expect(mock.swPatches).toEqual([{ program: 3 }]);
  });
});

describe('onAir follows Strom\'s switcher', () => {
  it('reports the group that owns the program input and writes the stored value back', async () => {
    // A Take timed out on our side but landed: Strom has b on program, the document still says a.
    mock.sw.program = 1;
    mock.sw.preview = 0;
    const res = await app.inject('/api/v1/groups/g1/playback');
    expect(res.json()).toMatchObject({ onAir: 'b', side: 'b', group: 'studio-g1-prv' });
    for (let i = 0; i < 100 && (await onAirInDb()) !== 'b'; i++) await new Promise((r) => setTimeout(r, 10));
    expect(await onAirInDb()).toBe('b');
  });
  it('keeps the stored value when the program input is a clip player of the same group,', async () => {
    mock.sw.program = 2; // group a's clip player
    expect((await app.inject('/api/v1/groups/g1/playback')).json()).toMatchObject({ onAir: 'a' });
  });
});

describe('the switcher\'s PATCH answer', () => {
  it('is {properties, rejected}, and a rejected property is an error', async () => {
    const { setSwitcher } = await import('../lib/switcher.js');
    const strom = new StromClient({ url: `http://127.0.0.1:${(mock as any).server.address().port}`, key: undefined });
    expect(await setSwitcher(strom, 'f1', { program: 1 })).toMatchObject({ program: 1 });
    await expect(setSwitcher(strom, 'f1', { bogus: 1 } as never)).rejects.toThrow(/rejected bogus/);
  });
});
