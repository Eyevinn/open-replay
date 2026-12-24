import { describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { migrateLibrary } from '../db/migrate-library.js';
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
      store.set(doc['_id'] as string, { ...doc, _rev: rev });
      return { ok: true, id: doc['_id'], rev };
    },
    get: async (id: string) => {
      const d = store.get(id);
      if (!d) throw err(404);
      return { ...d };
    },
    destroy: async (id: string, rev: string) => {
      const d = store.get(id);
      if (!d) throw err(404);
      if (d['_rev'] !== rev) throw err(409);
      store.delete(id);
      return { ok: true };
    },
    find: async ({ selector }: { selector: Record<string, unknown> }) => ({
      docs: [...store.values()].filter((d) =>
        Object.entries(selector).every(([k, v]) => (typeof v === 'object' && v !== null ? true : d[k] === v))),
    }),
  };
  return { server: { db: { get: async () => ({}) } }, docs } as unknown as Db;
}

const make = async () => buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, fakeDb());
const clipBody = { groupId: 'g1', name: 'Goal', streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000008000000000' };

describe('marks', () => {
  it('keeps the exact time as a string and filters by group', async () => {
    const app = await make();
    const t = '1800000000123456789';
    const res = await app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g1', t, name: ' Offside ', tag: 'ignored' } });
    expect(res.statusCode).toBe(201);
    expect(res.json().t).toBe(t);
    await app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g2', t } });
    const list = await app.inject('/api/v1/marks?groupId=g1');
    expect(list.json()).toHaveLength(1);
    expect(list.json()[0]).toEqual({ id: res.json().id, rev: res.json().rev, groupId: 'g1', t, name: 'Offside', createdAt: res.json().createdAt, updatedAt: res.json().updatedAt });
    expect(res.json()).not.toHaveProperty('tag');
  });

  it('has no name unless given, and an empty name on create is no name', async () => {
    const app = await make();
    const t = '1800000000123456789';
    const a = await app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g1', t } });
    const b = await app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g1', t, name: '  ' } });
    expect(a.json()).not.toHaveProperty('name');
    expect(b.statusCode).toBe(201);
    expect(b.json()).not.toHaveProperty('name');
    expect((await app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g1', t, name: 'x'.repeat(81) } })).statusCode).toBe(400);
  });

  it('is renamed and cleared by PATCH; 81 characters is a 400', async () => {
    const app = await make();
    const mark = (await app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g1', t: '5' } })).json();
    const url = `/api/v1/marks/${mark.id}`;
    const renamed = await app.inject({ method: 'PATCH', url, payload: { name: 'Goal' } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().name).toBe('Goal');
    expect((await app.inject({ method: 'PATCH', url, payload: { name: 'x'.repeat(81) } })).statusCode).toBe(400);
    expect((await app.inject(url)).json().name).toBe('Goal');
    const cleared = await app.inject({ method: 'PATCH', url, payload: { name: '' } });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).not.toHaveProperty('name');
    expect((await app.inject(url)).json()).not.toHaveProperty('name');
  });

  it('rejects a time that is not a decimal string', async () => {
    const app = await make();
    const res = await app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g1', t: 1.8e18 } });
    expect(res.statusCode).toBe(400);
  });
});

describe('clips', () => {
  it('creates with defaults, patches and deletes', async () => {
    const app = await make();
    const created = await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, speed: 0.5, starred: true, tag: 'x' } });
    expect(created.statusCode).toBe(201);
    const clip = created.json();
    expect(clip).toMatchObject({ number: 1, tags: [] });
    for (const k of ['starred', 'tag']) expect(clip).not.toHaveProperty(k);
    expect(clip.speed).toBe(0.5); // a clip saves its speed (ADR-0015)
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/clips/${clip.id}`, payload: { tags: ['goal', 'goal', 'home'], number: 99, groupId: 'g9' } });
    expect(patched.json()).toMatchObject({ number: 1, groupId: 'g1', tags: ['goal', 'home'], inT: clipBody.inT, speed: 0.5 }); // a patch without speed keeps it
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/clips/${clip.id}` })).statusCode).toBe(204);
    expect((await app.inject(`/api/v1/clips/${clip.id}`)).statusCode).toBe(404);
  });

  it('rejects an out point at or before the in point, on create and on patch', async () => {
    const app = await make();
    expect((await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, outT: clipBody.inT } })).statusCode).toBe(400);
    const { id } = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/clips/${id}`, payload: { outT: '1' } })).statusCode).toBe(400);
  });

  it('answers 409 when the patch carries a stale rev', async () => {
    const app = await make();
    const clip = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    await app.inject({ method: 'PATCH', url: `/api/v1/clips/${clip.id}`, payload: { name: 'Edited elsewhere' } });
    const stale = await app.inject({ method: 'PATCH', url: `/api/v1/clips/${clip.id}`, payload: { name: 'Mine', rev: clip.rev } });
    expect(stale.statusCode).toBe(409);
    expect((await app.inject(`/api/v1/clips/${clip.id}`)).json().name).toBe('Edited elsewhere');
  });

  it('does not serve one kind under another kind\'s path', async () => {
    const app = await make();
    const mark = (await app.inject({ method: 'POST', url: '/api/v1/marks', payload: { groupId: 'g1', t: '1' } })).json();
    expect((await app.inject(`/api/v1/clips/${mark.id}`)).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/clips/${mark.id}` })).statusCode).toBe(404);
  });
});

describe('clip numbers', () => {
  const mk = async (app: Awaited<ReturnType<typeof make>>, groupId: string) =>
    (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, groupId } })).json();

  it('counts per group and never reuses a number after a delete', async () => {
    const app = await make();
    const a = await mk(app, 'g1');
    const b = await mk(app, 'g1');
    const other = await mk(app, 'g2');
    expect([a.number, b.number, other.number]).toEqual([1, 2, 1]);
    await app.inject({ method: 'DELETE', url: `/api/v1/clips/${b.id}` });
    expect((await mk(app, 'g1')).number).toBe(3);
  });

  it('gives concurrent creates different numbers', async () => {
    const app = await make();
    const made = await Promise.all(Array.from({ length: 8 }, () => mk(app, 'g1')));
    expect(made.map((c) => c.number).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe('tags of a group', () => {
  const tagsUrl = (g = 'g1', name?: string) => `/api/v1/groups/${g}/tags${name ? `/${encodeURIComponent(name)}` : ''}`;
  const clip = async (app: Awaited<ReturnType<typeof make>>, tags: string[], groupId = 'g1') =>
    (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, groupId, tags } })).json();

  it('lists stored tags and tags clips carry, with counts', async () => {
    const app = await make();
    expect((await app.inject({ method: 'POST', url: tagsUrl(), payload: { name: 'unused' } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: tagsUrl(), payload: { name: 'unused' } })).statusCode).toBe(409);
    await clip(app, ['goal', 'home']);
    await clip(app, ['goal']);
    await clip(app, ['other-group'], 'g2');
    expect((await app.inject(tagsUrl())).json()).toEqual([{ name: 'goal', count: 2 }, { name: 'home', count: 1 }, { name: 'unused', count: 0 }]);
    expect((await app.inject({ method: 'POST', url: tagsUrl(), payload: { name: 'goal' } })).statusCode).toBe(409);
  });

  it('renames a tag on every clip of the group only', async () => {
    const app = await make();
    const a = await clip(app, ['goal', 'home']);
    const b = await clip(app, ['goal']);
    const o = await clip(app, ['goal'], 'g2');
    await app.inject({ method: 'POST', url: tagsUrl(), payload: { name: 'goal' } });
    const res = await app.inject({ method: 'PATCH', url: tagsUrl('g1', 'goal'), payload: { name: 'score' } });
    expect(res.json()).toEqual({ name: 'score', count: 2 });
    expect((await app.inject(`/api/v1/clips/${a.id}`)).json().tags).toEqual(['score', 'home']);
    expect((await app.inject(`/api/v1/clips/${b.id}`)).json().tags).toEqual(['score']);
    expect((await app.inject(`/api/v1/clips/${o.id}`)).json().tags).toEqual(['goal']);
    expect((await app.inject(tagsUrl())).json().map((t: { name: string }) => t.name)).toEqual(['home', 'score']);
    expect((await app.inject({ method: 'PATCH', url: tagsUrl('g1', 'nope'), payload: { name: 'x' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: tagsUrl('g1', 'score'), payload: { name: 'home' } })).statusCode).toBe(409);
  });

  it('deletes a tag from every clip and from the list', async () => {
    const app = await make();
    const a = await clip(app, ['goal', 'home']);
    await app.inject({ method: 'POST', url: tagsUrl(), payload: { name: 'goal' } });
    expect((await app.inject({ method: 'DELETE', url: tagsUrl('g1', 'goal') })).statusCode).toBe(204);
    expect((await app.inject(`/api/v1/clips/${a.id}`)).json().tags).toEqual(['home']);
    expect((await app.inject(tagsUrl())).json()).toEqual([{ name: 'home', count: 1 }]);
    expect((await app.inject({ method: 'DELETE', url: tagsUrl('g1', 'goal') })).statusCode).toBe(404);
  });
});

describe('records saved in the first shape', () => {
  it('are migrated: tag becomes tags, numbers follow creation order, speed and star go', async () => {
    const db = fakeDb();
    const put = (d: Record<string, unknown>) => db.docs.insert(d as never);
    const base = { type: 'clip', groupId: 'g1', name: 'c', streamId: 'cam-1', inT: '1', outT: '2', speed: 0.5, starred: true };
    await put({ ...base, _id: 'clip:b', createdAt: '2026-01-02T00:00:00Z', updatedAt: 'x', tag: 'goal' });
    await put({ ...base, _id: 'clip:a', createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x', tag: null });
    await put({ type: 'mark', _id: 'mark:m', groupId: 'g1', name: 'Offside', t: '5', tag: 'foul', createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x' });
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 1, clips: 2, playlists: 0 });
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db);
    const a = (await app.inject('/api/v1/clips/clip:a')).json();
    const b = (await app.inject('/api/v1/clips/clip:b')).json();
    expect([a.number, a.tags, b.number, b.tags]).toEqual([1, [], 2, ['goal']]);
    expect(b.speed).toBe(1); // existing clips start at 1, whatever the first shape stored
    const m = (await app.inject('/api/v1/marks/mark:m')).json();
    expect(m.name).toBe('Offside');
    expect(m).not.toHaveProperty('tag');
    expect((await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json().number).toBe(3);
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 0 });
  });

  it('give every clip a speed of 1 once, and keep a speed that was saved on purpose', async () => {
    const db = fakeDb();
    const put = (d: Record<string, unknown>) => db.docs.insert(d as never);
    const base = { type: 'clip', groupId: 'g1', name: 'c', streamId: 'cam-1', inT: '1', outT: '2', number: 1, tags: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x' };
    await put({ ...base, _id: 'clip:none' });
    await put({ ...base, _id: 'clip:slow', speed: 0.25 });
    await put({ ...base, _id: 'clip:odd', speed: 0.7 });
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 2, playlists: 0 });
    const speed = async (id: string) => ((await db.docs.get(id)) as unknown as { speed: number }).speed;
    expect([await speed('clip:none'), await speed('clip:slow'), await speed('clip:odd')]).toEqual([1, 0.25, 1]);
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 0 });
  });
});

describe('mark names across a restart', () => {
  it('a valid name with no tag is left alone; an invalid stored name is dropped', async () => {
    const db = fakeDb();
    const put = (d: Record<string, unknown>) => db.docs.insert(d as never);
    const base = { type: 'mark', groupId: 'g1', t: '5', createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x' };
    await put({ ...base, _id: 'mark:ok', name: 'Goal' });
    await put({ ...base, _id: 'mark:empty', name: '  ' });
    await put({ ...base, _id: 'mark:long', name: 'x'.repeat(81) });
    await put({ ...base, _id: 'mark:num', name: 7 });
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 3, clips: 0, playlists: 0 });
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db);
    expect((await app.inject('/api/v1/marks/mark:ok')).json().name).toBe('Goal');
    for (const id of ['empty', 'long', 'num']) expect((await app.inject(`/api/v1/marks/mark:${id}`)).json()).not.toHaveProperty('name');
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 0 });
  });
});

describe('playlists saved in the old shape', () => {
  it('get the group of their first clip, autoPlay off and audio on; one with no clip is dropped', async () => {
    const db = fakeDb();
    const put = (d: Record<string, unknown>) => db.docs.insert(d as never);
    const t = { createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x' };
    await put({ type: 'clip', _id: 'clip:a', groupId: 'g7', name: 'c', streamId: 'cam-1', inT: '1', outT: '2', number: 1, tags: [], ...t });
    await put({ type: 'playlist', _id: 'playlist:old', name: 'Old', endAction: 'loop', items: [{ clipId: 'clip:gone', speed: 1 }, { clipId: 'clip:a', speed: 0.5 }], ...t });
    await put({ type: 'playlist', _id: 'playlist:empty', name: 'Empty', endAction: 'freeze', items: [], ...t });
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 1, playlists: 2 }); // the clip has no speed yet: it gets 1
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db);
    expect((await app.inject('/api/v1/playlists/playlist:old')).json()).toMatchObject({
      groupId: 'g7', autoPlay: false, endAction: 'loop',
      items: [{ clipId: 'clip:gone', enabled: true, audio: true }, { clipId: 'clip:a', enabled: true, speed: 0.5, audio: true }],
    });
    const ids = ((await app.inject('/api/v1/playlists/playlist:old')).json().items as { entryId: string }[]).map((i) => i.entryId);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0) && new Set(ids).size === 2).toBe(true);
    expect((await app.inject('/api/v1/playlists/playlist:old')).json().items[0]).not.toHaveProperty('speed'); // 1 follows the clip
    expect((await app.inject('/api/v1/playlists/playlist:empty')).statusCode).toBe(404);
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 0 });
  });

  it('turn the four audio tracks into one switch: on when any track was on; idempotent', async () => {
    const db = fakeDb();
    const put = (d: Record<string, unknown>) => db.docs.insert(d as never);
    const t = { createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x' };
    const tracks = (audioTracks: boolean[]) => ({ clipId: 'clip:a', speed: 1, audioTracks });
    await put({ type: 'playlist', _id: 'playlist:t', groupId: 'g7', autoPlay: false, name: 'T', endAction: 'freeze', items: [tracks([true, true, false, false]), tracks([false, false, false, true]), tracks([false, false, false, false])], ...t });
    await put({ type: 'playlist', _id: 'playlist:new', groupId: 'g7', autoPlay: false, name: 'N', endAction: 'freeze', items: [{ entryId: 'e1', enabled: true, clipId: 'clip:a', audio: false }], ...t }); // the current shape: left alone
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 1 });
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db);
    const got = (await app.inject('/api/v1/playlists/playlist:t')).json();
    expect(got.items.map((i: Record<string, unknown>) => i['audio'])).toEqual([true, true, false]);
    expect(got.items.every((i: Record<string, unknown>) => !('audioTracks' in i))).toBe(true);
    expect((await app.inject('/api/v1/playlists/playlist:new')).json().items[0].audio).toBe(false);
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 0 });
  });
});

describe('a clip\'s audio switch', () => {
  it('is on by default, and can be saved off and changed', async () => {
    const app = await make();
    const a = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    expect(a.audio).toBe(true);
    const off = await app.inject({ method: 'PATCH', url: `/api/v1/clips/${a.id}`, payload: { audio: false } });
    expect(off.json().audio).toBe(false);
    expect((await app.inject(`/api/v1/clips/${a.id}`)).json().audio).toBe(false);
    const b = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, audio: false } })).json();
    expect(b.audio).toBe(false);
  });
});

describe('entry speeds across a restart (ADR-0015)', () => {
  const t = { createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x' };
  const setup = async () => {
    const db = fakeDb();
    const put = (d: Record<string, unknown>) => db.docs.insert(d as never);
    await put({ type: 'clip', _id: 'clip:a', groupId: 'g1', name: 'c', streamId: 'cam-1', inT: '1', outT: '2', number: 1, tags: [], speed: 1, ...t });
    const tracks = [true, true, false, false];
    await put({ type: 'playlist', _id: 'playlist:p', groupId: 'g1', name: 'P', autoPlay: false, endAction: 'freeze', ...t, items: [
      { clipId: 'clip:a', speed: 0.75, audioTracks: tracks }, // ties go to the faster: 1, and the field goes
      { clipId: 'clip:a', speed: 0.375, audioTracks: tracks }, // 0.5
      { clipId: 'clip:a', speed: 1, audioTracks: tracks },
      { clipId: 'clip:a', speed: 0.3, audioTracks: tracks }, // 0.25
      { clipId: 'clip:a', speed: 0.1, audioTracks: tracks }, // 0.25
      { clipId: 'clip:a', audioTracks: tracks },
    ] });
    return db;
  };
  const items = async (db: ReturnType<typeof fakeDb>) => ((await db.docs.get('playlist:p')) as unknown as { items: Record<string, unknown>[] }).items;

  it('snaps each speed to the nearest of 1, 0.5 and 0.25 and drops the field at 1; every entry gets an id and enabled', async () => {
    const db = await setup();
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 1 });
    const got = await items(db);
    expect(got.map((i) => i['speed'])).toEqual([undefined, 0.5, undefined, 0.25, 0.25, undefined]);
    expect(got.every((i) => i['enabled'] === true && typeof i['entryId'] === 'string')).toBe(true);
    expect(got.every((i) => i['audio'] === true && !('audioTracks' in i))).toBe(true); // ADR-0018: the tracks become one switch
    expect(new Set(got.map((i) => i['entryId'])).size).toBe(6);
  });

  it('a second run changes nothing, and an entry\'s own speed of 1 set after the migration is kept', async () => {
    const db = await setup();
    await migrateLibrary(db.docs);
    const first = await items(db);
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 0 });
    expect(await items(db)).toEqual(first);
    // The operator gives an entry its own 100 %: the next start must not take it for an old value and drop it.
    const doc = (await db.docs.get('playlist:p')) as unknown as Record<string, unknown>;
    await db.docs.insert({ ...doc, items: first.map((i, n) => (n === 0 ? { ...i, speed: 1 } : i)) } as never);
    expect(await migrateLibrary(db.docs)).toEqual({ marks: 0, clips: 0, playlists: 0 });
    expect((await items(db))[0]!['speed']).toBe(1);
  });
});

describe('caller-chosen ids', () => {
  it('uses the id it is given, refuses a taken one, and refuses one of the wrong kind', async () => {
    const app = await make();
    const mk = (id: string) => app.inject({ method: 'POST', url: '/api/v1/marks', payload: { id, groupId: 'g1', t: '1', utcMs: 1800000000000 } });
    const first = await mk('mark:abc-123');
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ id: 'mark:abc-123', utcMs: 1800000000000 });
    expect((await mk('mark:abc-123')).statusCode).toBe(409);
    expect((await mk('clip:abc-123')).statusCode).toBe(400);
  });
});

describe('playlists', () => {
  it('holds clips in order and refuses a clip that does not exist', async () => {
    const app = await make();
    const a = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    const b = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, name: 'Save' } })).json();
    const ok = await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'Highlights', items: [{ clipId: b.id }, { clipId: a.id, speed: 0.5 }] } });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().items).toEqual([
      { entryId: expect.any(String), enabled: true, clipId: b.id }, // no TAMS here: the lookup fails, the field stays absent and the save goes on (ADR-0022)
      { entryId: expect.any(String), enabled: true, clipId: a.id, speed: 0.5 },
    ]);
    expect(ok.json()).toMatchObject({ groupId: 'g1', autoPlay: false, endAction: 'freeze' });
    const missing = await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'Bad', items: [{ clipId: 'clip:nope' }] } });
    expect(missing.statusCode).toBe(400);
  });

  it('keeps a camera and the audio switch per entry, and refuses a playlist without a group or a bad speed', async () => {
    const app = await make();
    const a = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    const items = [{ clipId: a.id, streamId: 'cam-2', speed: 0.25, audio: false }, { clipId: a.id }];
    const res = await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'P', autoPlay: true, endAction: 'loop', items } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ autoPlay: true, endAction: 'loop' });
    expect(res.json().items[0]).toEqual({ ...items[0], entryId: expect.any(String), enabled: true, audioChannels: [] }); // an old audio: false reads as silent, with no lookup
    expect(res.json().items[1]).toEqual({ entryId: expect.any(String), enabled: true, clipId: a.id }); // no streamId: the clip's camera; no speed: follows the clip
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/playlists', payload });
    expect((await post({ name: 'No group' })).statusCode).toBe(400);
    for (const speed of [0, 1.5, 0.75]) expect((await post({ groupId: 'g1', name: 'x', items: [{ clipId: a.id, speed }] })).statusCode).toBe(400);
    expect((await post({ groupId: 'g1', name: 'x', items: [{ clipId: a.id, audio: 'yes' }] })).statusCode).toBe(400);
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/playlists/${res.json().id}`, payload: { groupId: 'g9', autoPlay: false } });
    expect(patched.json()).toMatchObject({ groupId: 'g1', autoPlay: false });
  });

  it('copies a playlist under a new name, in the same group, with the same entries', async () => {
    const app = await make();
    const a = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    const items = [{ clipId: a.id, streamId: 'cam-2', speed: 0.5, audio: false }];
    const pl = (await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'Original', endAction: 'live', items } })).json();
    const res = await app.inject({ method: 'POST', url: `/api/v1/playlists/${pl.id}/copy`, payload: { name: 'Copy' } });
    expect(res.statusCode).toBe(201);
    const copy = res.json();
    expect(copy.id).not.toBe(pl.id);
    expect(copy).toMatchObject({ name: 'Copy', groupId: 'g1', endAction: 'live', items: [{ ...items[0], enabled: true }] });
    await app.inject({ method: 'PATCH', url: `/api/v1/playlists/${copy.id}`, payload: { items: [] } });
    expect((await app.inject(`/api/v1/playlists/${pl.id}`)).json()).toMatchObject({ name: 'Original', items: [{ ...items[0], enabled: true }] });
    expect((await app.inject({ method: 'POST', url: '/api/v1/playlists/playlist:nope/copy', payload: { name: 'x' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/v1/playlists/${a.id}/copy`, payload: { name: 'x' } })).statusCode).toBe(404);
  });

  it('gives an entry sent without an entryId a new one, keeps one that is sent, and defaults enabled to true (#95 points 1, 2)', async () => {
    const app = await make();
    const a = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    const mk = await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'P', items: [{ clipId: a.id }, { clipId: a.id, entryId: 'mine-1', enabled: false }] } });
    const [x, y] = mk.json().items as { entryId: string; enabled: boolean }[];
    expect(x!.entryId).toMatch(/^[0-9a-f-]{36}$/);
    expect([x!.enabled, y!.entryId, y!.enabled]).toEqual([true, 'mine-1', false]);
    // A save that sends the ids back keeps them (also after a reorder or an Undo); one without an id gets a new one.
    const id = mk.json().id;
    const res = await app.inject({ method: 'PATCH', url: `/api/v1/playlists/${id}`, payload: { items: [{ clipId: a.id, entryId: 'mine-1' }, { clipId: a.id, entryId: x!.entryId }, { clipId: a.id }] } });
    const ids = (res.json().items as { entryId: string }[]).map((i) => i.entryId);
    expect(ids.slice(0, 2)).toEqual(['mine-1', x!.entryId]);
    expect(ids[2]).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.json().items[0].enabled).toBe(true);
    // The same id twice in one playlist is refused.
    const dup = await app.inject({ method: 'PATCH', url: `/api/v1/playlists/${id}`, payload: { items: [{ clipId: a.id, entryId: 'same' }, { clipId: a.id, entryId: 'same' }] } });
    expect(dup.statusCode).toBe(400);
    // A copy keeps its entries' ids: they only have to be unique within the playlist.
    const copy = (await app.inject({ method: 'POST', url: `/api/v1/playlists/${id}/copy`, payload: { name: 'C' } })).json();
    expect((copy.items as { entryId: string }[]).map((i) => i.entryId)).toEqual(ids);
  });

  it('takes a speed of 1, 0.5 or 0.25 on a clip and on an entry, and answers 400 to any other (ADR-0015)', async () => {
    const app = await make();
    for (const speed of [1, 0.5, 0.25]) expect((await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, speed } })).json().speed).toBe(speed);
    expect((await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json().speed).toBe(1);
    for (const speed of [0, 0.75, 2, 0.1]) expect((await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, speed } })).statusCode).toBe(400);
    const c = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/clips/${c.id}`, payload: { speed: 0.25 } })).json().speed).toBe(0.25);
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/clips/${c.id}`, payload: { speed: 0.6 } })).statusCode).toBe(400);
    const post = (speed: number) => app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'P', items: [{ clipId: c.id, speed }] } });
    expect((await post(0.5)).json().items[0].speed).toBe(0.5);
    expect((await post(0.75)).statusCode).toBe(400);
  });

  it('reorders by patching the items', async () => {
    const app = await make();
    const a = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    const b = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    const pl = (await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'P', items: [{ clipId: a.id }, { clipId: b.id }] } })).json();
    const res = await app.inject({ method: 'PATCH', url: `/api/v1/playlists/${pl.id}`, payload: { items: [{ clipId: b.id }, { clipId: a.id }] } });
    expect(res.json().items.map((i: { clipId: string }) => i.clipId)).toEqual([b.id, a.id]);
  });

  it('drops a deleted clip from the playlists that held it', async () => {
    const app = await make();
    const a = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    const b = (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody })).json();
    const pl = (await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'P', items: [{ clipId: a.id }, { clipId: b.id }] } })).json();
    await app.inject({ method: 'DELETE', url: `/api/v1/clips/${a.id}` });
    const after = (await app.inject(`/api/v1/playlists/${pl.id}`)).json();
    expect(after.items.map((i: { clipId: string }) => i.clipId)).toEqual([b.id]);
  });
});


describe('audio channels of a playlist entry (ADR-0022)', () => {
  const member = (role: string, audio = true) => ({ id: `m-${role}`, role, container_mapping: audio ? { audio_track: { channel_range: '0_1' } } : {} });
  const flows: Record<string, unknown> = {
    four: { id: 'four', flow_collection: [member('video', false), member('Main'), member('Commentary'), member('Crowd'), member('Ref')] },
    one: { id: 'one', flow_collection: [member('video', false), member('SRC')] },
  };
  const makeTams = async (get: (path: string) => Promise<unknown>) =>
    buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, fakeDb(), { tams: { get } as never });
  const lookup = (looked: string[] = []) => async (path: string) => {
    looked.push(path);
    const f = flows[path.replace('/flows/', '')];
    if (!f) throw new Error('gone');
    return f;
  };
  type App = Awaited<ReturnType<typeof make>>;
  const clip = async (app: App, extra: Record<string, unknown> = {}) =>
    (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, streamId: 'four', ...extra } })).json().id as string;
  const save = (app: App, items: object[]) => app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'P', items } });

  it('fills in all of the camera\'s channels for an entry that has none, from its own camera or its clip\'s', async () => {
    const app = await makeTams(lookup());
    const c = await clip(app);
    const res = await save(app, [{ clipId: c }, { clipId: c, streamId: 'one' }]);
    expect(res.statusCode).toBe(201);
    expect(res.json().items.map((i: Record<string, unknown>) => i['audioChannels'])).toEqual([[0, 1, 2, 3], [0]]);
    expect(res.json().items.every((i: Record<string, unknown>) => !('audio' in i))).toBe(true);
    // A patch with the items fills them in too.
    const back = await app.inject({ method: 'PATCH', url: `/api/v1/playlists/${res.json().id}`, payload: { items: [{ clipId: c }] } });
    expect(back.json().items[0].audioChannels).toEqual([0, 1, 2, 3]);
  });

  it('fills in an imported clip\'s entry from the imported file, not from a camera the entry has saved', async () => {
    const db = fakeDb();
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, { tams: { get: lookup() } as never });
    await (db as unknown as { docs: { insert: (d: object) => Promise<unknown> } }).docs.insert({ _id: 'clip:imp', type: 'clip', ...clipBody, streamId: 'four', imported: true });
    const res = await save(app, [{ clipId: 'clip:imp', streamId: 'one' }]);
    expect(res.json().items[0].audioChannels).toEqual([0, 1, 2, 3]);
  });

  it('gives an empty list, with no lookup, to an entry whose clip or own audio is off', async () => {
    const looked: string[] = [];
    const app = await makeTams(lookup(looked));
    const quiet = await clip(app, { audio: false });
    const loud = await clip(app);
    const res = await save(app, [{ clipId: quiet }, { clipId: loud, audio: false }]);
    expect(res.json().items.map((i: Record<string, unknown>) => i['audioChannels'])).toEqual([[], []]);
    expect(looked).toEqual([]);
  });

  it('leaves the field absent when the camera cannot be read, and the save succeeds', async () => {
    const app = await makeTams(lookup());
    const c = await clip(app, { streamId: 'missing-cam' });
    const res = await save(app, [{ clipId: c }]);
    expect(res.statusCode).toBe(201);
    expect(res.json().items[0]).not.toHaveProperty('audioChannels');
  });

  it('keeps a list that is sent, without a lookup, and keeps it in a copy', async () => {
    const looked: string[] = [];
    const app = await makeTams(lookup(looked));
    const c = await clip(app);
    const res = await save(app, [{ clipId: c, audioChannels: [2, 0] }, { clipId: c, audioChannels: [] }]);
    expect(res.json().items.map((i: Record<string, unknown>) => i['audioChannels'])).toEqual([[2, 0], []]);
    expect(looked).toEqual([]);
    const copy = await app.inject({ method: 'POST', url: `/api/v1/playlists/${res.json().id}/copy`, payload: { name: 'Copy' } });
    expect(copy.json().items.map((i: Record<string, unknown>) => i['audioChannels'])).toEqual([[2, 0], []]);
  });

  it('refuses a bad list: negative, fractional, repeated or more than 8', async () => {
    const app = await makeTams(lookup());
    const c = await clip(app);
    for (const audioChannels of [[-1], [0.5], [1, 1], [0, 1, 2, 3, 4, 5, 6, 7, 8], 'all']) {
      expect((await save(app, [{ clipId: c, audioChannels }])).statusCode).toBe(400);
    }
    expect((await save(app, [{ clipId: c, audioChannels: [0, 1, 2, 3, 4, 5, 6, 7] }])).statusCode).toBe(201);
  });

  it('keeps a clip\'s own list (and refuses a bad one), and an entry added from it starts from a copy (#201)', async () => {
    const looked: string[] = [];
    const app = await makeTams(lookup(looked));
    const c = await clip(app, { audioChannels: [3, 1] });
    expect((await app.inject(`/api/v1/clips/${c}`)).json().audioChannels).toEqual([3, 1]);
    const res = await save(app, [{ clipId: c }, { clipId: c, streamId: 'one' }]);
    expect(res.json().items.map((i: Record<string, unknown>) => i['audioChannels'])).toEqual([[3, 1], [3, 1]]); // the list wins over audio, with no lookup
    expect(looked).toEqual([]);
    // The entry's list is its own: a later change of the clip leaves it, and the other way round.
    await app.inject({ method: 'PATCH', url: `/api/v1/clips/${c}`, payload: { audioChannels: [0] } });
    expect((await app.inject(`/api/v1/playlists/${res.json().id}`)).json().items[0].audioChannels).toEqual([3, 1]);
    const again = await save(app, [{ clipId: c }]);
    expect(again.json().items[0].audioChannels).toEqual([0]);
    await app.inject({ method: 'PATCH', url: `/api/v1/playlists/${again.json().id}`, payload: { items: [{ ...again.json().items[0], audioChannels: [2] }] } });
    expect((await app.inject(`/api/v1/clips/${c}`)).json().audioChannels).toEqual([0]);
    // An empty list on the clip is silent for the entry, though its audio flag is on.
    const quiet = await clip(app, { audioChannels: [] });
    expect((await save(app, [{ clipId: quiet }])).json().items[0].audioChannels).toEqual([]);
    for (const audioChannels of [[-1], [1, 1], [0, 1, 2, 3, 4, 5, 6, 7, 8], 'all']) {
      expect((await app.inject({ method: 'PATCH', url: `/api/v1/clips/${c}`, payload: { audioChannels } })).statusCode).toBe(400);
    }
  });

  it('an old clip with no list still reads its audio flag (#201)', async () => {
    const app = await makeTams(lookup());
    const loud = await clip(app);
    expect((await app.inject(`/api/v1/clips/${loud}`)).json()).not.toHaveProperty('audioChannels');
    expect((await save(app, [{ clipId: loud }])).json().items[0].audioChannels).toEqual([0, 1, 2, 3]);
  });

  it('plays silent after the migration when the list is empty, and does not touch an old entry that has no list', async () => {
    const db = fakeDb();
    const put = (d: Record<string, unknown>) => db.docs.insert(d as never);
    const t = { createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x' };
    await put({ type: 'clip', _id: 'clip:a', groupId: 'g8', name: 'c', streamId: 'cam-1', inT: '1', outT: '2', speed: 1, tags: [], number: 1, audio: true, ...t });
    await put({ type: 'playlist', _id: 'playlist:p', groupId: 'g8', autoPlay: false, name: 'N', endAction: 'freeze', ...t, items: [
      { entryId: 'e1', enabled: true, clipId: 'clip:a', audioChannels: [] },
      { entryId: 'e2', enabled: true, clipId: 'clip:a', audio: false },
    ] });
    await migrateLibrary(db.docs);
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db);
    const items = (await app.inject('/api/v1/playlists/playlist:p')).json().items;
    // The migration may write `audio: true` back; the list still decides.
    expect(items[0].audioChannels).toEqual([]);
    expect(items[1]).not.toHaveProperty('audioChannels');
    expect(items[1].audio).toBe(false);
  });
});
