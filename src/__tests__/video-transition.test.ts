import { describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { entryTransition, playlistTransition } from '../lib/video-transition.js';
import { buildServer } from '../server.js';
import { fakeDb } from './fake-db.js';

const serve = (db: Db) => buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db);
type App = Awaited<ReturnType<typeof serve>>;

const DEFAULTS = { type: 'cut', durationMs: 400, alignment: 'centred', curve: 'linear', fadeColour: '#000000', wipeDirection: 'leftToRight', fadeInMs: 0, fadeOutMs: 0 };
const url = '/api/v1/settings/video-transition';
const audioUrl = '/api/v1/settings/audio-transition';

const addClip = async (app: App) =>
  (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { groupId: 'g1', name: 'Goal', streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000008000000000' } })).json().id as string;
const addPlaylist = (app: App, extra: Record<string, unknown> = {}) =>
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
type Entry = { entryId: string; enabled: boolean; clipId: string; videoTransition?: Record<string, unknown> };
const effective = (p: { videoTransition?: object; items: Entry[] }) => p.items.map((i) => entryTransition(p.videoTransition, i.videoTransition));

describe('system defaults', () => {
  it('are read, changed in part, and still there after a restart', async () => {
    const db = fakeDb();
    const app = await serve(db);
    expect((await app.inject(url)).json()).toEqual(DEFAULTS);
    expect((await app.inject({ method: 'PATCH', url, payload: { type: 'wipe', durationMs: 500 } })).statusCode).toBe(200);
    await app.inject({ method: 'PATCH', url, payload: { fadeColour: '#FF0000', fadeOutMs: 1000 } });
    await app.close();
    expect((await (await serve(db)).inject(url)).json()).toEqual({ ...DEFAULTS, type: 'wipe', durationMs: 500, fadeColour: '#FF0000', fadeOutMs: 1000 });
  });
});

describe('playlists', () => {
  it('a new one gets a copy of the system defaults, with what it sends on top', async () => {
    const app = await serve(fakeDb());
    const plain = await addPlaylist(app);
    expect(plain.statusCode).toBe(201);
    expect(plain.json().videoTransition).toEqual(DEFAULTS);
    await app.inject({ method: 'PATCH', url, payload: { wipeDirection: 'rightToLeft', fadeInMs: 300 } });
    const own = (await addPlaylist(app, { videoTransition: { type: 'mix' } })).json();
    expect(own.videoTransition).toEqual({ ...DEFAULTS, wipeDirection: 'rightToLeft', fadeInMs: 300, type: 'mix' });
  });

  it('a change of the system defaults changes no existing playlist', async () => {
    const db = fakeDb();
    const app = await serve(db);
    const made = (await addPlaylist(app)).json();
    const old = await addOld(db);
    await app.inject({ method: 'PATCH', url, payload: { type: 'fadeIn', durationMs: 900, fadeInMs: 800 } });
    expect(await read(app, made.id)).toEqual(made);
    expect(await read(app, old)).not.toHaveProperty('videoTransition');
  });

  it('an old one reads as a cut with no fades, also after another field is saved', async () => {
    const db = fakeDb();
    const app = await serve(db);
    const old = await addOld(db);
    await app.inject({ method: 'PATCH', url, payload: { type: 'mix', fadeInMs: 500 } });
    expect((await patch(app, old, { name: 'Renamed' })).statusCode).toBe(200);
    const saved = await read(app, old);
    expect(saved).not.toHaveProperty('videoTransition');
    expect(saved.items[0]).not.toHaveProperty('videoTransition');
    expect(playlistTransition(saved.videoTransition)).toEqual(DEFAULTS);
    expect(effective(saved)).toMatchObject([{ type: 'cut', durationMs: 0 }]);
  });

  it('a changed playlist setting applies to every entry without an override of it, and to no other', async () => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { videoTransition: { type: 'mix' }, items: [{ clipId }, { clipId, videoTransition: { durationMs: 700 } }, { clipId, videoTransition: { type: 'wipe' } }] })).json();
    expect((await patch(app, p.id, { videoTransition: { durationMs: 1200 } })).statusCode).toBe(200);
    const saved = await read(app, p.id);
    expect(saved.videoTransition).toEqual({ ...DEFAULTS, type: 'mix', durationMs: 1200 });
    expect(effective(saved).map((e) => e.durationMs)).toEqual([1200, 700, 1200]);
    expect(effective(saved).map((e) => e.type)).toEqual(['mix', 'mix', 'wipe']);
    expect(effective(saved)[0]).not.toHaveProperty('fadeInMs');
  });

  it.each([
    ['type', 'fadeOut'], ['durationMs', 0], ['alignment', 'end'], ['curve', 'linear'], ['fadeColour', '#ffffff'], ['wipeDirection', 'rightToLeft'],
  ])('an override of %s can be set and removed on its own', async (key, value) => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const other = key === 'alignment' ? { fadeColour: '#123456' } : { alignment: 'start' };
    const p = (await addPlaylist(app, { videoTransition: { type: 'mix' }, items: [{ clipId, videoTransition: other }] })).json();
    const entry = p.items[0];
    await patch(app, p.id, { items: [{ ...entry, videoTransition: { ...other, [key]: value } }] });
    expect((await read(app, p.id)).items[0].videoTransition).toEqual({ ...other, [key]: value });
    await patch(app, p.id, { items: [{ ...entry, videoTransition: other }] });
    const after = await read(app, p.id);
    expect(after.items[0].videoTransition).toEqual(other);
    expect(effective(after)[0]![key as 'type']).toBe((after.videoTransition as Record<string, unknown>)[key]);
    // Saving without the field removes the last override.
    const { videoTransition: _gone, ...bare } = entry;
    await patch(app, p.id, { items: [bare] });
    expect((await read(app, p.id)).items[0]).not.toHaveProperty('videoTransition');
  });

  it('an added entry follows the playlist, and overrides stay with their entry through reorder, removal and switching off', async () => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { videoTransition: { type: 'mix', fadeInMs: 200, fadeOutMs: 300 },
      items: [{ clipId, videoTransition: { type: 'wipe' } }, { clipId, videoTransition: { type: 'vFade' } }] })).json();
    const [a, b] = p.items as [Entry, Entry];
    const save = async (items: unknown[]) => (await patch(app, p.id, { items })).json();
    const byId = (saved: { items: Entry[] }) => saved.items.map((i) => [i.entryId, i.videoTransition?.['type']]);

    const added = await save([a, b, { clipId }]);
    expect(added.items[2]).not.toHaveProperty('videoTransition');
    expect(effective(added)[2]).toMatchObject({ type: 'mix', durationMs: 400 });
    const c = added.items[2] as Entry;

    const reordered = await save([c, b, a]);
    expect(byId(reordered)).toEqual([[c.entryId, undefined], [b.entryId, 'vFade'], [a.entryId, 'wipe']]);

    // Without b, a follows c: the settings that apply there are a's own.
    const removed = await save([c, a]);
    expect(byId(removed)).toEqual([[c.entryId, undefined], [a.entryId, 'wipe']]);
    expect(effective(removed)[1]).toMatchObject({ type: 'wipe' });

    const off = await save([c, { ...b, enabled: false }, a]);
    expect(off.items[1]).toMatchObject({ enabled: false, videoTransition: { type: 'vFade' } });
    expect(effective(off)[2]).toMatchObject({ type: 'wipe' });

    for (const saved of [added, reordered, removed, off]) expect(saved.videoTransition).toEqual(p.videoTransition);
  });

  it('copying keeps the settings and the overrides, also after the system defaults changed', async () => {
    const db = fakeDb();
    const app = await serve(db);
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { videoTransition: { type: 'vFade', fadeInMs: 1000 }, items: [{ clipId, videoTransition: { durationMs: 100 } }] })).json();
    await app.inject({ method: 'PATCH', url, payload: { durationMs: 1500 } });
    const copy = (await app.inject({ method: 'POST', url: `/api/v1/playlists/${p.id}/copy`, payload: { name: 'Copy' } })).json();
    expect(copy.videoTransition).toEqual(p.videoTransition);
    expect(copy.items[0].videoTransition).toEqual({ durationMs: 100 });
    const oldCopy = await app.inject({ method: 'POST', url: `/api/v1/playlists/${await addOld(db)}/copy`, payload: { name: 'Old copy' } });
    expect(oldCopy.json()).not.toHaveProperty('videoTransition');
  });

  it('keeps both copies of a duplicated entry with their overrides', async () => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { items: [{ clipId, videoTransition: { type: 'fadeIn' } }] })).json();
    const { entryId: _id, ...dup } = p.items[0];
    const saved = (await patch(app, p.id, { items: [p.items[0], dup] })).json();
    expect(saved.items.map((i: Entry) => i.videoTransition)).toEqual([{ type: 'fadeIn' }, { type: 'fadeIn' }]);
  });
});

describe('video and audio are separate', () => {
  it.each([
    ['video', url, 'videoTransition', audioUrl, 'audioTransition'],
    ['audio', audioUrl, 'audioTransition', url, 'videoTransition'],
  ])('a change of a %s setting leaves the other as it was', async (_name, changedUrl, changed, keptUrl, kept) => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    const p = (await addPlaylist(app, { items: [{ clipId, audioTransition: { type: 'fadeIn' }, videoTransition: { type: 'fadeOut' } }] })).json();
    const before = (await app.inject(keptUrl)).json();
    await app.inject({ method: 'PATCH', url: changedUrl, payload: { type: 'vFade', durationMs: 900, fadeInMs: 800 } });
    expect((await app.inject(keptUrl)).json()).toEqual(before);
    await patch(app, p.id, { [changed]: { type: 'vFade', durationMs: 900, fadeInMs: 800 } });
    const afterPlaylist = await read(app, p.id);
    expect(afterPlaylist[kept]).toEqual(p[kept]);
    expect(afterPlaylist[changed]).toMatchObject({ type: 'vFade', durationMs: 900, fadeInMs: 800 });
    await patch(app, p.id, { items: [{ ...afterPlaylist.items[0], [changed]: { type: 'cut' } }] });
    const after = await read(app, p.id);
    expect(after.items[0][kept]).toEqual(p.items[0][kept]);
    expect(after.items[0][changed]).toEqual({ type: 'cut' });
    expect(after[kept]).toEqual(p[kept]);
  });
});

describe('a cut', () => {
  it('lasts 0 ms, whatever is stored or inherited', () => {
    expect(entryTransition({ type: 'mix', durationMs: 800 }, { type: 'cut', durationMs: 500 }).durationMs).toBe(0);
    expect(entryTransition({ type: 'cut', durationMs: 800 }, undefined).durationMs).toBe(0);
    expect(entryTransition({ type: 'cut', durationMs: 800 }, { durationMs: 500 }).durationMs).toBe(0);
    // The stored duration is kept for an entry that chooses another type.
    expect(entryTransition({ type: 'cut', durationMs: 800 }, { type: 'mix' }).durationMs).toBe(800);
  });
});

describe('values that are not valid', () => {
  const bad: [string, Record<string, unknown>][] = [
    ['durationMs', { durationMs: 2001 }], ['durationMs', { durationMs: -1 }], ['durationMs', { durationMs: 1.5 }], ['durationMs', { durationMs: '200' }],
    ['type', { type: 'dissolve' }], ['alignment', { alignment: 'left' }], ['curve', { curve: 'equalPower' }], ['fadeColour', { fadeColour: 'black' }],
    ['fadeColour', { fadeColour: '#fff' }], ['wipeDirection', { wipeDirection: 'topToBottom' }], ['offsetMs', { offsetMs: 100 }],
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
    refused(await addPlaylist(app, { videoTransition: value }), field);
    refused(await patch(app, p.id, { videoTransition: value }), field);
    refused(await patch(app, p.id, { items: [{ ...p.items[0], videoTransition: value }] }), field);
    expect((await app.inject(url)).json()).toEqual(DEFAULTS);
    expect(await read(app, p.id)).toEqual(p);
  });

  it('includes a playlist fade on an entry', async () => {
    const app = await serve(fakeDb());
    const clipId = await addClip(app);
    refused(await addPlaylist(app, { items: [{ clipId, videoTransition: { fadeInMs: 100 } }] }), 'fadeInMs');
  });

  it('the limits themselves are accepted', async () => {
    const app = await serve(fakeDb());
    const res = await app.inject({ method: 'PATCH', url, payload: { durationMs: 2000, fadeInMs: 2000, fadeOutMs: 2000 } });
    expect(res.statusCode).toBe(200);
  });
});
