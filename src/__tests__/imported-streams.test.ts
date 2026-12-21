import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/index.js';
import { IMPORTED_TAG, IMPORTED_TAG_VALUE, deleteStreamIfUnused, isImported } from '../lib/imported.js';
import { resolveCameras, type StoreReader } from '../lib/replay-set.js';
import { listStreams } from '../lib/streams.js';
import { TamsClient } from '../lib/tams.js';
import { buildServer } from '../server.js';

/** In-memory nano stand-in: equality selectors and the _rev rule. */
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
    find: async ({ selector, limit }: { selector: Record<string, unknown>; limit?: number }) => ({
      docs: [...store.values()]
        .filter((d) => Object.entries(selector).every(([k, v]) => (typeof v === 'object' && v !== null ? true : d[k] === v)))
        .slice(0, limit ?? Infinity),
    }),
  };
  return { server: { db: { get: async () => ({}) } }, docs } as unknown as Db;
}

const marked = { [IMPORTED_TAG]: IMPORTED_TAG_VALUE };
const storeOf = (answers: Record<string, unknown>): StoreReader => ({
  get: async <T,>(path: string): Promise<T> => {
    if (!(path in answers)) throw new Error(`the store answered 404 for ${path}`);
    return answers[path] as T;
  },
});

describe('isImported', () => {
  it('is true only for the marker tag with its value', () => {
    expect(isImported({ tags: marked })).toBe(true);
    expect(isImported({ tags: { [IMPORTED_TAG]: 'false' } })).toBe(false);
    expect(isImported({ tags: { angle: 'video_in_0' } })).toBe(false);
    expect(isImported({})).toBe(false);
  });
  it('has a name the gateway reads whole (no dot)', () => {
    expect(IMPORTED_TAG).not.toContain('.');
  });
});

describe('listStreams', () => {
  it('leaves imported flows out', async () => {
    const seg = [{ timerange: '[100:0_200:0)' }];
    const tams = storeOf({
      '/flows': [{ id: 'cam', label: 'Cam' }, { id: 'imp', label: 'File', tags: marked }],
      '/flows/cam/segments?limit=1': seg, '/flows/cam/segments?limit=1&reverse_order=true': seg,
      '/flows/imp/segments?limit=1': seg, '/flows/imp/segments?limit=1&reverse_order=true': seg,
    }) as unknown as TamsClient;
    expect((await listStreams(tams, 1e12)).map((s) => s.id)).toEqual(['cam']);
  });
});

describe('resolveCameras', () => {
  const video = (id: string, tags?: Record<string, string>) => ({ id, format: 'urn:x-nmos:format:video', label: id, ...(tags ? { tags } : {}) });
  it('leaves imported flows out of a tag selector', async () => {
    const s = storeOf({ '/flows?tag.g=1': [video('cam', { g: '1' }), video('imp', { g: '1', ...marked })] });
    const r = await resolveCameras(s, { selector: { kind: 'tags', tags: ['g=1'] }, cameras: {} });
    expect(r.cameras.map((c) => c.flowId)).toEqual(['cam']);
    expect(r.problems).toEqual([]);
  });
  it('reports an imported flow id of a fixed list as a problem, not a camera', async () => {
    const s = storeOf({ '/flows/cam': video('cam'), '/flows/imp': video('imp', marked) });
    const r = await resolveCameras(s, { selector: { kind: 'endpoints', flowIds: ['cam', 'imp'] }, cameras: {} });
    expect(r.cameras.map((c) => c.flowId)).toEqual(['cam']);
    expect(r.problems).toEqual(['imp is an imported stream, not a camera.']);
  });
  it('a list of only an imported flow has that one problem', async () => {
    const s = storeOf({ '/flows/imp': video('imp', marked) });
    const r = await resolveCameras(s, { selector: { kind: 'endpoints', flowIds: ['imp'] }, cameras: {} });
    expect(r.cameras).toEqual([]);
    expect(r.problems).toEqual(['imp is an imported stream, not a camera.']);
  });
});

/** A gateway as a map of flows; records the DELETE calls. */
function stubGateway(flows: Record<string, unknown>) {
  const deleted: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
    const id = decodeURIComponent(new URL(url).pathname.replace('/flows/', ''));
    if (init?.method === 'DELETE') {
      deleted.push(id);
      return new Response(null, { status: id in flows ? 204 : 404 });
    }
    return id in flows ? new Response(JSON.stringify(flows[id])) : new Response('{}', { status: 404 });
  }));
  return deleted;
}
const client = () => new TamsClient({ url: 'http://localhost:3500', serviceId: 's' });
afterEach(() => vi.unstubAllGlobals());

describe('TamsClient.deleteImportedFlow', () => {
  it('deletes the flow and its members when it carries the marker', async () => {
    const deleted = stubGateway({ imp: { id: 'imp', tags: marked, flow_collection: [{ id: 'imp-v' }, { id: 'imp-a' }] }, 'imp-v': {}, 'imp-a': {} });
    expect(await client().deleteImportedFlow('imp')).toBe(true);
    expect(deleted).toEqual(['imp-v', 'imp-a', 'imp']);
  });
  it('refuses a flow without the marker, deleting nothing', async () => {
    const deleted = stubGateway({ cam: { id: 'cam', tags: { angle: 'video_in_0' }, flow_collection: [{ id: 'cam-v' }] } });
    expect(await client().deleteImportedFlow('cam')).toBe(false);
    expect(deleted).toEqual([]);
  });
  it('does nothing for a flow that is gone', async () => {
    const deleted = stubGateway({});
    expect(await client().deleteImportedFlow('gone')).toBe(false);
    expect(deleted).toEqual([]);
  });
});

describe('deleting the last clip of an imported stream', () => {
  const clip = (groupId: string, streamId: string) => ({ groupId, streamId, name: 'c', inT: '0', outT: '10' });
  const setup = async (flows: Record<string, unknown>) => {
    const deleted = stubGateway(flows);
    const db = fakeDb();
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, { tams: client() as never });
    const make = async (groupId: string, streamId: string) =>
      (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clip(groupId, streamId) })).json().id as string;
    const del = (id: string) => app.inject({ method: 'DELETE', url: `/api/v1/clips/${id}` });
    return { deleted, db, make, del };
  };
  const flows = { imp: { id: 'imp', tags: marked, flow_collection: [{ id: 'imp-v' }] }, 'imp-v': {}, cam: { id: 'cam', tags: {} } };

  it('deletes the stream with its last clip, not before', async () => {
    const { deleted, make, del } = await setup(flows);
    const a = await make('g1', 'imp');
    const b = await make('g2', 'imp'); // another group, same stream
    expect((await del(a)).statusCode).toBe(204);
    expect(deleted).toEqual([]);
    expect((await del(b)).statusCode).toBe(204);
    expect(deleted).toEqual(['imp-v', 'imp']);
  });
  it('never deletes a camera stream, and the clip delete still succeeds', async () => {
    const { deleted, make, del } = await setup(flows);
    expect((await del(await make('g1', 'cam'))).statusCode).toBe(204);
    expect(deleted).toEqual([]);
  });
  it('answers 204 when the store cannot be reached', async () => {
    const { make, del } = await setup(flows);
    const id = await make('g1', 'imp');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect((await del(id)).statusCode).toBe(204);
  });
});

describe('deleteStreamIfUnused', () => {
  it('does not delete while a clip uses the stream, and deletes once none does', async () => {
    const deleted = stubGateway({ imp: { id: 'imp', tags: marked } });
    const db = fakeDb();
    await db.docs.insert({ _id: 'clip:1', type: 'clip', streamId: 'imp', createdAt: 'x' } as never);
    expect(await deleteStreamIfUnused(client(), db.docs as never, 'imp')).toBe(false);
    await db.docs.destroy('clip:1', (await db.docs.get('clip:1'))._rev!);
    expect(await deleteStreamIfUnused(client(), db.docs as never, 'imp')).toBe(true);
    expect(deleted).toEqual(['imp']);
  });
});
