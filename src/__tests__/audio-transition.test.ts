import { describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { entryTransition, playlistTransition } from '../lib/audio-transition.js';
import { buildServer } from '../server.js';

/** In-memory nano stand-in that honours equality selectors and CouchDB's _rev rule. */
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
      store.set(doc['_id'] as string, structuredClone({ ...doc, _rev: rev }));
      return { ok: true, id: doc['_id'], rev };
    },
    get: async (id: string) => {
      const d = store.get(id);
      if (!d) throw err(404);
      return structuredClone(d);
    },
    find: async ({ selector }: { selector: Record<string, unknown> }) => ({
      docs: [...store.values()].filter((d) =>
        Object.entries(selector).every(([k, v]) => (typeof v === 'object' && v !== null ? true : d[k] === v))),
    }),
  };
  return { server: { db: { get: async () => ({}) } }, docs } as unknown as Db;
}

const serve = (db: Db) => buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db);
type App = Awaited<ReturnType<typeof serve>>;

const DEFAULTS = { type: 'mix', durationMs: 200, alignment: 'centred', offsetMs: 0, curve: 'equalPower', fadeInMs: 0, fadeOutMs: 0 };
const url = '/api/v1/settings/audio-transition';

const addClip = async (app: App) =>
  (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { groupId: 'g1', name: 'Goal', streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000008000000000' } })).json().id as string;
const addPlaylist = async (app: App, extra: Record<string, unknown> = {}) =>
  app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { name: 'P', groupId: 'g1', ...extra } });
const read = async (app: App, id: string) => (await app.inject(`/api/v1/playlists/${id}`)).json();
const patch = (app: App, id: string, payload: Record<string, unknown>) => app.inject({ method: 'PATCH', url: `/api/v1/playlists/${id}`, payload });
/** A playlist saved before the settings existed. */
const addOld = async (db: Db) => {
  await db.docs.insert({ _id: 'clip:x', type: 'clip', groupId: 'g1' } as never).catch(() => undefined);
  await db.docs.insert({ _id: 'playlist:old', type: 'playlist', name: 'Old', groupId: 'g1', autoPlay: false, endAction: 'freeze',
    items: [{ entryId: 'e1', enabled: true, clipId: 'clip:x' }], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as never);
  return 'playlist:old';
};

describe('system defaults', () => {
  it('are read, changed in part, and still there after a restart', async () => {
    const db = fakeDb();
    const app = await serve(db);
    expect((await app.inject(url)).json()).toEqual(DEFAULTS);
    const first = await app.inject({ method: 'PATCH', url, payload: { type: 'vFade', durationMs: 500 } });
    expect(first.statusCode).toBe(200);
    await app.inject({ method: 'PATCH', url, payload: { fadeOutMs: 1000 } });
    await app.close();
    expect((await (await serve(db)).inject(url)).json()).toEqual({ ...DEFAULTS, type: 'vFade', durationMs: 500, fadeOutMs: 1000 });
  });
});

describe('playlists', () => {
  it('a new one gets a copy of the system defaults, with what it sends on top', async () => {
    const app = await serve(fakeDb());
    const plain = await addPlaylist(app);
    expect(plain.statusCode).toBe(201);
    expect(plain.json().audioTransition).toEqual(DEFAULTS);
    await app.inject({ method: 'PATCH', url, payload: { curve: 'linear', fadeInMs: 300 } });
    const own = (await addPlaylist(app, { audioTransition: { type: 'cut' } })).json();
    expect(own.audioTransition).toEqual({ ...DEFAULTS, curve: 'linear', fadeInMs: 300, type: 'cut' });
  });

  it('a change of the system defaults changes no existing playlist', async () => {
    const db = fakeDb();
    const app = await serve(db);
    const made = (await addPlaylist(app)).json();
    const old = await addOld(db);
    await app.inject({ method: 'PATCH', url, payload: { type: 'fadeIn', durationMs: 900, fadeInMs: 800 } });
    expect(await read(app, made.id)).toEqual(made);
    expect(await read(app, old)).not.toHaveProperty('audioTransition');
  });

  it('an old one reads as a cut with no fades, also after another field is saved', async () => {
    const db = fakeDb();
    const app = await serve(db);
    const old = await addOld(db);
    expect((await patch(app, old, { name: 'Renamed' })).statusCode).toBe(200);
    const saved = await read(app, old);
    expect(saved).not.toHaveProperty('audioTransition');
    expect(saved.items[0]).not.toHaveProperty('audioTransition');
    expect(playlistTransition(saved.audioTransition)).toEqual({ ...DEFAULTS, type: 'cut' });
    expect(entryTransition(saved.audioTransition, saved.items[0].audioTransition)).toMatchObject({ type: 'cut' });
    await patch(app, old, { audioTransition: { durationMs: 400 } });
    expect(playlistTransition((await read(app, old)).audioTransition)).toEqual({ ...DEFAULTS, type: 'cut', durationMs: 400 });
  });

  it('a changed playlist setting applies to every entry without an override of it, and to no other', async () => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { items: [{ clipId }, { clipId, audioTransition: { durationMs: 700 } }, { clipId, audioTransition: { type: 'cut' } }] })).json();
    expect((await patch(app, p.id, { audioTransition: { durationMs: 1200 } })).statusCode).toBe(200);
    const saved = await read(app, p.id);
    expect(saved.audioTransition).toEqual({ ...DEFAULTS, durationMs: 1200 });
    const effective = saved.items.map((i: { audioTransition?: object }) => entryTransition(saved.audioTransition, i.audioTransition));
    expect(effective.map((e: { durationMs: number }) => e.durationMs)).toEqual([1200, 700, 1200]);
    expect(effective.map((e: { type: string }) => e.type)).toEqual(['mix', 'mix', 'cut']);
    expect(effective[0]).not.toHaveProperty('fadeInMs');
  });

  it.each([
    ['type', 'fadeOut'], ['durationMs', 0], ['alignment', 'end'], ['offsetMs', -2000], ['curve', 'linear'],
  ])('an override of %s can be set and removed on its own', async (key, value) => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const other = key === 'curve' ? { offsetMs: 50 } : { curve: 'linear' };
    const p = (await addPlaylist(app, { items: [{ clipId, audioTransition: other }] })).json();
    const entry = p.items[0];
    await patch(app, p.id, { items: [{ ...entry, audioTransition: { ...other, [key]: value } }] });
    expect((await read(app, p.id)).items[0].audioTransition).toEqual({ ...other, [key]: value });
    await patch(app, p.id, { items: [{ ...entry, audioTransition: other }] });
    const after = await read(app, p.id);
    expect(after.items[0].audioTransition).toEqual(other);
    expect(entryTransition(after.audioTransition, after.items[0].audioTransition)[key as 'type']).toBe((DEFAULTS as Record<string, unknown>)[key]);
  });

  it('copying keeps the settings and the overrides, also after the system defaults changed', async () => {
    const db = fakeDb();
    const app = await serve(db);
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { audioTransition: { type: 'vFade', fadeInMs: 1000 }, items: [{ clipId, audioTransition: { offsetMs: 100 } }] })).json();
    await app.inject({ method: 'PATCH', url, payload: { durationMs: 1500 } });
    const copy = (await app.inject({ method: 'POST', url: `/api/v1/playlists/${p.id}/copy`, payload: { name: 'Copy' } })).json();
    expect(copy.audioTransition).toEqual(p.audioTransition);
    expect(copy.items[0].audioTransition).toEqual({ offsetMs: 100 });
    const oldCopy = await app.inject({ method: 'POST', url: `/api/v1/playlists/${await addOld(db)}/copy`, payload: { name: 'Old copy' } });
    expect(oldCopy.json()).not.toHaveProperty('audioTransition');
  });

  it('keeps both copies of a duplicated entry with their overrides', async () => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { items: [{ clipId, audioTransition: { type: 'fadeIn' } }] })).json();
    const { entryId: _id, ...dup } = p.items[0];
    const saved = (await patch(app, p.id, { items: [p.items[0], dup] })).json();
    expect(saved.items.map((i: { audioTransition: object }) => i.audioTransition)).toEqual([{ type: 'fadeIn' }, { type: 'fadeIn' }]);
  });
});

describe('values that are not valid', () => {
  const bad: [string, Record<string, unknown>][] = [
    ['durationMs', { durationMs: 2001 }], ['durationMs', { durationMs: -1 }], ['durationMs', { durationMs: 1.5 }], ['durationMs', { durationMs: '200' }],
    ['offsetMs', { offsetMs: 2001 }], ['offsetMs', { offsetMs: -2001 }], ['type', { type: 'wipe' }], ['alignment', { alignment: 'left' }],
    ['curve', { curve: 'log' }], ['duration', { duration: 100 }],
  ];
  const fades: [string, Record<string, unknown>][] = [['fadeInMs', { fadeInMs: 2001 }], ['fadeOutMs', { fadeOutMs: -1 }]];
  const refused = (res: { statusCode: number; body: string }, field: string) => {
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain(field);
  };

  it.each([...bad, ...fades])('are refused naming %s: %o', async (field, value) => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { items: [{ clipId }] })).json();
    refused(await app.inject({ method: 'PATCH', url, payload: value }), field);
    refused(await addPlaylist(app, { audioTransition: value }), field);
    refused(await patch(app, p.id, { audioTransition: value }), field);
    refused(await patch(app, p.id, { items: [{ ...p.items[0], audioTransition: value }] }), field);
    expect((await app.inject(url)).json()).toEqual(DEFAULTS);
    expect(await read(app, p.id)).toEqual(p);
  });

  it('includes a playlist fade on an entry', async () => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    refused(await addPlaylist(app, { items: [{ clipId, audioTransition: { fadeInMs: 100 } }] }), 'fadeInMs');
  });

  it('the limits themselves are accepted', async () => {
    const app = await serve(fakeDb());
    const res = await app.inject({ method: 'PATCH', url, payload: { durationMs: 2000, offsetMs: 2000, fadeInMs: 2000, fadeOutMs: 2000 } });
    expect(res.statusCode).toBe(200);
  });
});
