import { describe, expect, it } from 'vitest';
import type { Db } from '../db/index.js';
import { buildServer } from '../server.js';

const db = { server: { db: { get: async () => ({}) } }, docs: { config: { db: 'test' } } } as unknown as Db;
const base = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };
const audio = { audio_track: { channel_range: '0_1' } };
const flows = [{ id: 'cam-1', label: 'Cam 1', flow_collection: [{ id: 'a0', role: 'Main', container_mapping: audio }, { id: 'a1', container_mapping: audio }] }];
const tams = { get: async (p: string) => (p === '/flows' ? flows : [{ timerange: '[1764165000:0_1764165001:0)' }]) } as never;

describe('audio channels of a stream (#267)', () => {
  it('are listed as index and label only, and cannot be named', async () => {
    const app = await buildServer(base, db, { tams });
    const list = await app.inject('/api/v1/streams');
    expect(list.statusCode).toBe(200);
    expect(list.json()[0].channels).toStrictEqual([{ index: 0, label: 'Main' }, { index: 1, label: '' }]);
    const put = await app.inject({ method: 'PUT', url: '/api/v1/streams/cam-1/channels/0', payload: { name: 'Arena' } });
    expect(put.statusCode).toBe(404);
    await app.close();
  });
});
