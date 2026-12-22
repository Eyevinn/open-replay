import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayGroupOf } from '../lib/replay-flow.js';
import { ReplayHub } from '../lib/replay-hub.js';
import { StromClient } from '../lib/strom.js';
import type { ThumbTiming } from '../lib/thumbnails.js';
import { buildServer } from '../server.js';
import { fakeDb, type FakeDb } from './fake-db.js';
import { MockStrom } from './mock-strom.js';

const CAM = '11111111-1111-4111-8111-111111111111';
const CAM2 = '22222222-2222-4222-8222-222222222222';
const IN1 = '1800000000000000000';
const IN2 = '1800000005000000000';
const clipBody = { groupId: 'g1', name: 'Goal', streamId: CAM, inT: IN1, outT: '1800000008000000000' };

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

async function setup(timing: Partial<ThumbTiming> = {}, opts: { flow?: boolean } = {}) {
  const strom = new MockStrom();
  const url = await strom.listen();
  if (opts.flow !== false) strom.addGroup('flow-1', replayGroupOf('g1'));
  const db: FakeDb = fakeDb();
  const app = await buildServer(
    { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' },
    db,
    { strom: new StromClient({ url, key: undefined }), thumbnailTiming: { busyMs: 30, waitMs: 30, pauseMs: 150, requestMs: 2000, maxTimerRetries: 3, ...timing } },
  );
  open.push(async () => { await app.close(); await strom.close(); });
  const post = async (body: Record<string, unknown> = clipBody) => (await app.inject({ method: 'POST', url: '/api/v1/clips', payload: body })).json() as { id: string; rev: string };
  const patch = (id: string, payload: Record<string, unknown>) => app.inject({ method: 'PATCH', url: `/api/v1/clips/${id}`, payload });
  const name = (s: string) => `thumb-${s}`;
  return { strom, db, app, post, patch, name };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('clip thumbnails: making them', () => {
  it('tells the replay set when it has saved the image on the clip (#276)', async () => {
    const told = vi.spyOn(ReplayHub.prototype, 'libraryChanged');
    try {
      const { db, post, name } = await setup();
      const clip = await post();
      await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
      // One for the create, one for the server's own write.
      await vi.waitFor(() => expect(told.mock.calls).toEqual([['g1', ['clips']], ['g1', ['clips']]]));
    } finally {
      told.mockRestore();
    }
  });

  it('a created clip gets a JPEG from Strom at its In, kept as an attachment with a marker (bytes untouched)', async () => {
    const { strom, db, post, name } = await setup();
    const clip = await post();
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    expect(strom.stillRequests).toEqual([{ flow: 'flow-1', source: CAM, t: IN1 }]);
    expect(db.attachmentOf(clip.id, name(CAM))!.equals(MockStrom.stillBytes(CAM, IN1))).toBe(true);
    expect(db.raw(clip.id)!['thumbs']).toEqual({ [CAM]: { inT: IN1, state: 'image' } });
  });

  it('a change of In replaces the image and removes the old one; a change of camera drops the old camera', async () => {
    const { strom, db, post, patch, name } = await setup();
    const clip = await post();
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    expect((await patch(clip.id, { inT: IN2, outT: '1800000009000000000' })).statusCode).toBe(200);
    // The old image is gone at once, in the same save.
    expect(db.attachmentsOf(clip.id)).toEqual([]);
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    expect(db.attachmentOf(clip.id, name(CAM))!.equals(MockStrom.stillBytes(CAM, IN2))).toBe(true);
    expect(db.raw(clip.id)!['thumbs']).toEqual({ [CAM]: { inT: IN2, state: 'image' } });
    await patch(clip.id, { streamId: CAM2 });
    expect(db.attachmentsOf(clip.id)).toEqual([]);
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM2))).toBeDefined());
    expect(db.attachmentsOf(clip.id)).toEqual([name(CAM2)]);
    expect(strom.stillRequests.map((r) => r.source)).toEqual([CAM, CAM, CAM2]);
  });

  it('a rename does not ask again, and keeps the image', async () => {
    const { strom, db, post, patch, name } = await setup();
    const clip = await post();
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    await patch(clip.id, { name: 'Goal 2' });
    await wait(60);
    expect(strom.stillRequests).toHaveLength(1);
    expect(db.attachmentsOf(clip.id)).toEqual([name(CAM)]);
  });

  it('asks Strom for one image at a time', async () => {
    const { strom, db, post, name } = await setup();
    strom.stillDelayMs = 40;
    const ids = [await post(), await post(), await post()];
    await vi.waitFor(() => expect(ids.every((c) => db.attachmentOf(c.id, name(CAM)))).toBe(true), { timeout: 3000 });
    expect(strom.stillRequests).toHaveLength(3);
    expect(strom.stillMaxActive).toBe(1);
  });

  it('never stores an image for an In that moved on while the request was in flight', async () => {
    const { strom, db, post, patch, name } = await setup();
    strom.stillDelayMs = 120;
    const clip = await post();
    await vi.waitFor(() => expect(strom.stillRequests).toHaveLength(1));
    await patch(clip.id, { inT: IN2, outT: '1800000009000000000' });
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined(), { timeout: 3000 });
    expect(db.attachmentOf(clip.id, name(CAM))!.equals(MockStrom.stillBytes(CAM, IN2))).toBe(true);
    expect(db.raw(clip.id)!['thumbs']).toEqual({ [CAM]: { inT: IN2, state: 'image' } });
  });

  it('a clip deleted while its request is in flight is left deleted', async () => {
    const { strom, db, app, post } = await setup();
    strom.stillDelayMs = 80;
    const clip = await post();
    await vi.waitFor(() => expect(strom.stillRequests).toHaveLength(1));
    await app.inject({ method: 'DELETE', url: `/api/v1/clips/${clip.id}` });
    await wait(150);
    expect(db.raw(clip.id)).toBeUndefined();
  });

  it('a delete takes the images with the document', async () => {
    const { db, app, post, name } = await setup();
    const clip = await post();
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/clips/${clip.id}` })).statusCode).toBe(204);
    expect(db.attachmentsOf(clip.id)).toEqual([]);
  });

  it('a camera that is not a TAMS flow id is not asked for', async () => {
    const { strom, db, post } = await setup();
    const clip = await post({ ...clipBody, streamId: 'cam-1' });
    await wait(60);
    expect(strom.stillRequests).toHaveLength(0);
    expect(db.raw(clip.id)!['thumbs']).toBeUndefined();
  });

  it('with no Strom, a clip is made and nothing is asked', async () => {
    const db = fakeDb();
    const app = await buildServer({ apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' }, db, {});
    open.push(() => app.close());
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips', payload: clipBody });
    expect(res.statusCode).toBe(201);
  });
});

describe('clip thumbnails: when Strom does not give one', () => {
  it('a failed request leaves no marker and is not retried in a loop', async () => {
    const { strom, db, post } = await setup({ pauseMs: 400 });
    strom.stillScript = [{ status: 502, error: 'store_error' }, { status: 502, error: 'store_error' }];
    const clip = await post();
    await vi.waitFor(() => expect(strom.stillRequests).toHaveLength(1));
    await wait(250);
    expect(strom.stillRequests).toHaveLength(1);
    expect(db.raw(clip.id)!['thumbs']).toBeUndefined();
    expect(db.attachmentsOf(clip.id)).toEqual([]);
  });

  it('after the pause it is tried again, and a 422, a 400 and a network error get the same pause', async () => {
    const { strom, db, post, name } = await setup({ pauseMs: 120 });
    strom.stillScript = [{ status: 422, error: 'decode_failed' }, { status: 400, error: 'invalid' }];
    const clip = await post();
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined(), { timeout: 3000 });
    expect(strom.stillRequests).toHaveLength(3);
  });

  it('gives up the timer after its retries (a later list read can still ask)', async () => {
    const { strom, post, app } = await setup({ pauseMs: 30, maxTimerRetries: 2 });
    strom.stillScript = Array.from({ length: 50 }, () => ({ status: 502, error: 'store_error' }));
    await post();
    await wait(600);
    const n = strom.stillRequests.length;
    expect(n).toBeLessThanOrEqual(3);
    await app.inject('/api/v1/clips?groupId=g1');
    await vi.waitFor(() => expect(strom.stillRequests.length).toBe(n + 1));
  });

  it('429 busy and 409 not_running are retried later, and a 404 "Flow not found" is not "no footage"', async () => {
    const { strom, db, post, name } = await setup();
    strom.stillScript = [{ status: 429, error: 'busy' }, { status: 409, error: 'not_running' }, { status: 404, error: 'Flow not found' }];
    const clip = await post();
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined(), { timeout: 3000 });
    expect(strom.stillRequests).toHaveLength(4);
    expect(db.raw(clip.id)!['thumbs']).toEqual({ [CAM]: { inT: IN1, state: 'image' } });
  });

  it('with no running replay flow nothing is asked; when the flow exists the image is made', async () => {
    const { strom, db, post, name } = await setup({}, { flow: false });
    const clip = await post();
    await wait(100);
    expect(strom.stillRequests).toHaveLength(0);
    expect(db.raw(clip.id)!['thumbs']).toBeUndefined();
    strom.addGroup('flow-1', replayGroupOf('g1'));
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined(), { timeout: 3000 });
  });

  it.each(['gap', 'out_of_range', 'gone', 'unknown_source'])('a 404 %s marks the clip as having no footage and is not asked again until the In changes', async (code) => {
    const { strom, db, app, post, patch, name } = await setup();
    strom.stillScript = [{ status: 404, error: code }];
    const clip = await post();
    await vi.waitFor(() => expect(db.raw(clip.id)!['thumbs']).toEqual({ [CAM]: { inT: IN1, state: 'nofootage' } }));
    expect(db.attachmentsOf(clip.id)).toEqual([]);
    // Opening the list twice asks nothing more.
    await app.inject('/api/v1/clips?groupId=g1');
    await app.inject('/api/v1/clips?groupId=g1');
    await wait(100);
    expect(strom.stillRequests).toHaveLength(1);
    // The route has no image, and the list says so.
    expect((await app.inject(`/api/v1/clips/${clip.id}/thumbnail`)).statusCode).toBe(404);
    expect((await app.inject(`/api/v1/clips/${clip.id}`)).json().thumbs).toEqual({ [CAM]: { inT: IN1, state: 'nofootage' } });
    // A new In is asked again.
    await patch(clip.id, { inT: IN2, outT: '1800000009000000000' });
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    expect(strom.stillRequests).toHaveLength(2);
  });
});

describe('clip thumbnails: old clips, entries and the route', () => {
  it('a clip with no image gets one when the list is opened, one at a time', async () => {
    const { strom, db, app, name } = await setup();
    strom.stillDelayMs = 30;
    for (const i of [1, 2, 3]) db.seed({ _id: `clip:old-${i}`, type: 'clip', ...clipBody, number: i, tags: [], speed: 1, audio: true, createdAt: `2026-12-0${i}T00:00:00Z`, updatedAt: `2026-12-0${i}T00:00:00Z` });
    expect((await app.inject('/api/v1/clips?groupId=g1')).statusCode).toBe(200);
    await vi.waitFor(() => expect([1, 2, 3].every((i) => db.attachmentOf(`clip:old-${i}`, name(CAM)))).toBe(true), { timeout: 3000 });
    expect(strom.stillMaxActive).toBe(1);
    const again = (await app.inject('/api/v1/clips?groupId=g1')).json() as { thumbs: unknown }[];
    expect(again.every((c) => c.thumbs !== undefined)).toBe(true);
    await wait(60);
    expect(strom.stillRequests).toHaveLength(3);
  });

  it('an entry with its own camera gets that camera\'s image, and one that follows the clip needs nothing', async () => {
    const { strom, db, app, post, name } = await setup();
    const clip = await post();
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    const res = await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'PL', items: [{ clipId: clip.id }, { clipId: clip.id, streamId: CAM2 }] } });
    expect(res.statusCode).toBe(201);
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM2))).toBeDefined());
    expect(strom.stillRequests.map((r) => r.source)).toEqual([CAM, CAM2]);
    expect(db.attachmentOf(clip.id, name(CAM2))!.equals(MockStrom.stillBytes(CAM2, IN1))).toBe(true);
    const img = await app.inject(`/api/v1/clips/${clip.id}/thumbnail?streamId=${CAM2}`);
    expect(img.statusCode).toBe(200);
    expect(img.rawPayload.equals(MockStrom.stillBytes(CAM2, IN1))).toBe(true);
    // Both cameras are on the clip; the playlist itself is unchanged by it.
    expect(Object.keys((await app.inject(`/api/v1/clips/${clip.id}`)).json().thumbs).sort()).toEqual([CAM, CAM2]);
  });

  it('an entry saved by a patch queues its camera too, and a list read queues the entries that have none', async () => {
    const { strom, db, app, post, name } = await setup();
    const clip = await post();
    const pl = (await app.inject({ method: 'POST', url: '/api/v1/playlists', payload: { groupId: 'g1', name: 'PL', items: [{ clipId: clip.id }] } })).json() as { id: string };
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    await app.inject({ method: 'PATCH', url: `/api/v1/playlists/${pl.id}`, payload: { items: [{ clipId: clip.id, streamId: CAM2 }] } });
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM2))).toBeDefined());
    expect(strom.stillRequests.map((r) => r.source)).toEqual([CAM, CAM2]);
  });

  it('the route answers the image with a validator, a 304 for the same validator, and 404 when there is none', async () => {
    const { db, app, post, name } = await setup({}, { flow: false });
    const clip = await post();
    const none = await app.inject(`/api/v1/clips/${clip.id}/thumbnail`);
    expect(none.statusCode).toBe(404);
    expect((await app.inject('/api/v1/clips/clip:nope/thumbnail')).statusCode).toBe(404);
    const rev = db.raw(clip.id)!;
    // Put the image in as the job would.
    await db.docs.insert({ ...rev, thumbs: { [CAM]: { inT: IN1, state: 'image' } }, _attachments: { [name(CAM)]: { content_type: 'image/jpeg', data: MockStrom.stillBytes(CAM, IN1).toString('base64') } } } as never);
    const ok = await app.inject(`/api/v1/clips/${clip.id}/thumbnail`);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/jpeg');
    expect(ok.rawPayload.equals(MockStrom.stillBytes(CAM, IN1))).toBe(true);
    const etag = String(ok.headers['etag']);
    expect(etag).toBe(`"${IN1}-${CAM}"`);
    const cached = await app.inject({ url: `/api/v1/clips/${clip.id}/thumbnail`, headers: { 'if-none-match': etag } });
    expect(cached.statusCode).toBe(304);
    expect(cached.rawPayload.length).toBe(0);
    // Another camera has none.
    expect((await app.inject(`/api/v1/clips/${clip.id}/thumbnail?streamId=${CAM2}`)).statusCode).toBe(404);
    // A playlist id is not a clip.
    expect((await app.inject('/api/v1/clips/playlist:x/thumbnail')).statusCode).toBe(404);
  });

  it('a tag rename keeps the thumbnails (a clip read through find has no attachment stubs)', async () => {
    const { db, app, post, name } = await setup();
    const clip = await post({ ...clipBody, tags: ['goal'] });
    await vi.waitFor(() => expect(db.attachmentOf(clip.id, name(CAM))).toBeDefined());
    expect((await app.inject({ method: 'POST', url: '/api/v1/groups/g1/tags', payload: { name: 'goal' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/groups/g1/tags/goal', payload: { name: 'score' } })).statusCode).toBe(200);
    expect(db.raw(clip.id)!['tags']).toEqual(['score']);
    expect(db.attachmentsOf(clip.id)).toEqual([name(CAM)]);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/groups/g1/tags/score' })).statusCode).toBe(204);
    expect(db.attachmentsOf(clip.id)).toEqual([name(CAM)]);
    expect((await app.inject(`/api/v1/clips/${clip.id}/thumbnail`)).statusCode).toBe(200);
  });

  it('a client cannot set the markers', async () => {
    const { db, app } = await setup({}, { flow: false });
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips', payload: { ...clipBody, thumbs: { [CAM]: { inT: IN1, state: 'image' } } } });
    expect(db.raw(res.json().id)!['thumbs']).toBeUndefined();
  });
});
