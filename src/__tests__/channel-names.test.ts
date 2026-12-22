import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../server.js';
import { fakeDb, type FakeDb } from './fake-db.js';
import { FakeTams } from './fake-tams.js';

/** The fake TAMS, with the flow listing the streams route reads and cameras that carry audio. */
class AudioTams extends FakeTams {
  override async get<T>(path: string): Promise<T> {
    if (path === '/flows') return [...this.flows.values()].filter((f) => this.segments.has(f['id'])) as T;
    return super.get<T>(path);
  }
  channels(id: string, roles: string[]) {
    this.flows.get(id)!['flow_collection'] = [{ id: `${id}-v`, role: 'video' }, ...roles.map((role, i) => ({ id: `${id}-a${i}`, role, container_mapping: { audio_track: i } }))];
  }
}

let db: FakeDb;
let tams: AudioTams;
let app: Awaited<ReturnType<typeof buildServer>>;
const config = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };

beforeEach(async () => {
  db = fakeDb();
  tams = new AudioTams();
  tams.channels('cam-1', ['SRC', 'PGM']);
  app = await buildServer(config, db, { tams: tams as never });
});
afterEach(() => app.close());

const put = (name: unknown, index: number | string = 0, id = 'cam-1') => app.inject({ method: 'PUT', url: `/api/v1/streams/${id}/channels/${index}`, payload: { name } });
const channelsOf = async (id = 'cam-1') => ((await app.inject('/api/v1/streams')).json() as { id: string; channels: unknown[] }[]).find((s) => s.id === id)!.channels;

describe('track names', () => {
  it('saves a trimmed name per camera and channel, and returns it on the streams', async () => {
    tams.channels('cam-2', ['SRC']);
    expect((await put('  Arena  ')).statusCode).toBe(204);
    expect((await put('Commentator', 1)).statusCode).toBe(204);
    expect(await channelsOf()).toEqual([{ index: 0, label: 'SRC', name: 'Arena' }, { index: 1, label: 'PGM', name: 'Commentator' }]);
    expect(await channelsOf('cam-2')).toEqual([{ index: 0, label: 'SRC' }]);
  });

  it('is read by another API on the same database', async () => {
    await put('Arena');
    const other = await buildServer(config, db, { tams: tams as never });
    expect((await other.inject('/api/v1/streams')).json().find((s: { id: string }) => s.id === 'cam-1').channels[0].name).toBe('Arena');
    await other.close();
  });

  it('clears the name on an empty string or only spaces', async () => {
    for (const empty of ['', '   ']) {
      await put('Arena');
      expect((await put(empty)).statusCode).toBe(204);
      expect((await channelsOf())[0]).toEqual({ index: 0, label: 'SRC' });
    }
  });

  it('takes 24 characters, counted after trimming, and refuses 25', async () => {
    expect((await put(`  ${'x'.repeat(24)}  `)).statusCode).toBe(204);
    expect((await put('y'.repeat(25))).statusCode).toBe(400);
    expect((await channelsOf())[0]).toMatchObject({ name: 'x'.repeat(24) });
  });

  it('refuses a missing name and a bad channel index', async () => {
    expect((await put(undefined)).statusCode).toBe(400);
    expect((await put('Arena', -1)).statusCode).toBe(400);
    expect((await put('Arena', 'one')).statusCode).toBe(400);
  });

  it('keeps the name of a channel the camera no longer has, without returning it', async () => {
    await put('Interview', 1);
    tams.channels('cam-1', ['SRC']);
    expect(await channelsOf()).toEqual([{ index: 0, label: 'SRC' }]);
    tams.channels('cam-1', ['SRC', 'PGM']);
    expect((await channelsOf())[1]).toEqual({ index: 1, label: 'PGM', name: 'Interview' });
  });

  it('keeps both of two saves made at once on one camera', async () => {
    await Promise.all([put('Arena', 0), put('Commentator', 1)]);
    expect((await channelsOf()).map((c) => (c as { name: string }).name)).toEqual(['Arena', 'Commentator']);
  });
});
