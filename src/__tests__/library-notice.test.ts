import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReplayHub } from '../lib/replay-hub.js';
import type { LibraryList } from '../lib/replay-state.js';
import { buildServer } from '../server.js';
import { fakeDb } from './fake-db.js';

/**
 * The library change notice (ADR-0025, #276): every route that writes marks, clips, playlists or tags tells the replay set what changed. The
 * writes the server makes on its own thread of work (an imported clip, a stored thumbnail) are in `media-import.test.ts` and
 * `thumbnails.test.ts`; that the notice reaches a socket is in `replay-socket.test.ts`.
 */

const clipBody = { groupId: 'g1', name: 'Goal', streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000008000000000' };

interface Ids { mark: string; clip: string; tagged: string; playlist: string }
type Sent = [string, LibraryList[]];
interface Case {
  name: string;
  method: 'POST' | 'PATCH' | 'DELETE';
  url: (ids: Ids) => string;
  payload?: (ids: Ids) => object;
  sends: Sent[];
}

const CASES: Case[] = [
  { name: 'a mark is created', method: 'POST', url: () => '/marks', payload: () => ({ groupId: 'g1', t: '5' }), sends: [['g1', ['marks']]] },
  { name: 'a mark is changed', method: 'PATCH', url: (i) => `/marks/${i.mark}`, payload: () => ({ name: 'Offside' }), sends: [['g1', ['marks']]] },
  { name: 'a mark is moved to another group', method: 'PATCH', url: (i) => `/marks/${i.mark}`, payload: () => ({ groupId: 'g2' }), sends: [['g2', ['marks']], ['g1', ['marks']]] },
  { name: 'a mark is deleted', method: 'DELETE', url: (i) => `/marks/${i.mark}`, sends: [['g1', ['marks']]] },
  { name: 'a clip is created', method: 'POST', url: () => '/clips', payload: () => clipBody, sends: [['g1', ['clips']]] },
  { name: 'a clip with a tag is created', method: 'POST', url: () => '/clips', payload: () => ({ ...clipBody, tags: ['Foul'] }), sends: [['g1', ['clips', 'tags']]] },
  { name: 'a clip is changed', method: 'PATCH', url: (i) => `/clips/${i.clip}`, payload: () => ({ name: 'Save' }), sends: [['g1', ['clips']]] },
  { name: 'a clip is tagged', method: 'PATCH', url: (i) => `/clips/${i.clip}`, payload: () => ({ tags: ['Foul'] }), sends: [['g1', ['clips', 'tags']]] },
  { name: 'a clip that no playlist holds is deleted', method: 'DELETE', url: (i) => `/clips/${i.clip}`, sends: [['g1', ['clips']]] },
  { name: 'a deleted clip leaves a playlist and takes its tag', method: 'DELETE', url: (i) => `/clips/${i.tagged}`, sends: [['g1', ['clips', 'playlists', 'tags']]] },
  { name: 'a playlist is created', method: 'POST', url: () => '/playlists', payload: () => ({ groupId: 'g1', name: 'Halftime', items: [] }), sends: [['g1', ['playlists']]] },
  { name: 'a playlist is changed', method: 'PATCH', url: (i) => `/playlists/${i.playlist}`, payload: () => ({ name: 'Full time' }), sends: [['g1', ['playlists']]] },
  { name: 'a playlist is copied', method: 'POST', url: (i) => `/playlists/${i.playlist}/copy`, payload: () => ({ name: 'Copy' }), sends: [['g1', ['playlists']]] },
  { name: 'a playlist is deleted', method: 'DELETE', url: (i) => `/playlists/${i.playlist}`, sends: [['g1', ['playlists']]] },
  { name: 'a tag is created', method: 'POST', url: () => '/groups/g1/tags', payload: () => ({ name: 'Card' }), sends: [['g1', ['tags']]] },
  { name: 'a tag that no clip carries is renamed', method: 'PATCH', url: () => '/groups/g1/tags/Spare', payload: () => ({ name: 'Extra' }), sends: [['g1', ['tags']]] },
  { name: 'a tag rename rewrites clips', method: 'PATCH', url: () => '/groups/g1/tags/Goal', payload: () => ({ name: 'Score' }), sends: [['g1', ['tags', 'clips']]] },
  { name: 'a tag that no clip carries is deleted', method: 'DELETE', url: () => '/groups/g1/tags/Spare', sends: [['g1', ['tags']]] },
  { name: 'a tag delete rewrites clips', method: 'DELETE', url: () => '/groups/g1/tags/Goal', sends: [['g1', ['tags', 'clips']]] },
  // Nothing is saved, so nothing is told.
  { name: 'a refused clip', method: 'POST', url: () => '/clips', payload: () => ({ ...clipBody, outT: '1' }), sends: [] },
  { name: 'a tag that exists', method: 'POST', url: () => '/groups/g1/tags', payload: () => ({ name: 'Spare' }), sends: [] },
  { name: 'a tag renamed to its own name', method: 'PATCH', url: () => '/groups/g1/tags/Goal', payload: () => ({ name: 'Goal' }), sends: [] },
  { name: 'a stale change', method: 'PATCH', url: (i) => `/clips/${i.clip}`, payload: () => ({ rev: 'old', name: 'x' }), sends: [] },
];

afterEach(() => vi.restoreAllMocks());

describe('the library change notice', () => {
  it.each(CASES)('$name', async ({ method, url, payload, sends }) => {
    const told = vi.spyOn(ReplayHub.prototype, 'libraryChanged');
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, fakeDb());
    const make = async (path: string, body: object) => (await app.inject({ method: 'POST', url: `/api/v1${path}`, payload: body })).json().id as string;
    const mark = await make('/marks', { groupId: 'g1', t: '1' });
    const clip = await make('/clips', clipBody);
    const tagged = await make('/clips', { ...clipBody, tags: ['Goal'] });
    const playlist = await make('/playlists', { groupId: 'g1', name: 'Show', items: [{ clipId: tagged }] });
    await make('/groups/g1/tags', { name: 'Spare' });
    told.mockClear();
    const ids = { mark, clip, tagged, playlist };
    const res = await app.inject({ method, url: `/api/v1${url(ids)}`, ...(payload ? { payload: payload(ids) } : {}) });
    // A case that expects a notice must have been accepted.
    if (sends.length > 0) expect(res.statusCode).toBeLessThan(300);
    expect(told.mock.calls).toEqual(sends);
    await app.close();
  });
});
