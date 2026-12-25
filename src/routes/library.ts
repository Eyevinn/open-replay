import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope, MangoSelector } from 'nano';
import { z } from 'zod';
import { isConflict, isNotFound, type Db } from '../db/index.js';
import {
  clipInput, clipPatch, clipSchema, counterId, tagListId, tagNameSchema, tagSchema, markInput, markPatch, markSchema,
  playlistCopyInput, playlistInput, playlistPatch, playlistSchema,
  thumbName, type LibraryDoc, type ThumbMarkers,
} from '../db/library-types.js';
import { readSystemDefaults } from '../lib/audio-transition.js';
import { nextClipNumber as nextNumber } from '../lib/clip-number.js';
import { deleteStreamIfUnused } from '../lib/imported.js';
import { hasMarker, pruneThumbs, type Thumbnails } from '../lib/thumbnails.js';
import { readSystemDefaults as readVideoDefaults } from '../lib/video-transition.js';
import type { LibraryList, LibraryNotify } from '../lib/replay-state.js';
import { RunningPlaylists } from '../lib/running-playlists.js';
import { streamChannels } from '../lib/streams.js';
import type { Connections } from '../lib/tams-connections.js';

type Doc = LibraryDoc<Record<string, unknown>>;

/** `message` carries the detail of a failed validation, which would otherwise be cut from the reply. */
const error = z.object({ error: z.string(), message: z.string().optional() });
const idParams = z.object({ id: z.string().min(1) });

const LIST_OF = { mark: 'marks', clip: 'clips', playlist: 'playlists' } as const;

/** The tags a document carries, in one order, to see whether a write changed them (a clip's tags feed the group's tag list and its counts). */
const tagKey = (doc: Record<string, unknown> | undefined) => JSON.stringify([...new Set((doc?.['tags'] as string[] | undefined) ?? [])].sort());

function toApi(doc: Doc): Record<string, unknown> {
  const { _id, _rev, type: _type, ...rest } = doc;
  return { ...rest, id: _id, rev: _rev ?? '' };
}

/** Checks a body against the rules a schema can't express. Returns an error message, or null when fine. */
type Check = (next: Record<string, unknown>) => Promise<string | null> | string | null;

interface Resource {
  kind: keyof typeof LIST_OF;
  path: string;
  input: z.ZodTypeAny;
  patch: z.ZodTypeAny;
  output: z.ZodTypeAny;
  /** Query filters that map to document fields, for example `groupId`. */
  filters: string[];
  check?: Check;
  /** Adds server-given fields to a new document, before it is stored. */
  beforeInsert?: (body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Writes a delete makes to other documents, to keep them consistent. Answers the other lists it changed. */
  cascadeDelete?: (id: string, doc: Doc) => Promise<LibraryList[]>;
  /** Runs after a delete has been told to the clients. */
  afterDelete?: (id: string, doc: Doc) => Promise<void>;
  /** Turns a patch into the fields to lay over the stored document, for a field that is changed in part. */
  mergePatch?: (cur: Doc, patch: Record<string, unknown>) => Record<string, unknown>;
  /** Gives a document its server-given fields before it is stored, on create and on patch. */
  prepare?: (doc: Record<string, unknown>) => Record<string, unknown>;
  /** An async step after `prepare`, for what needs a lookup (the channels of a playlist's entries). Runs on create, and on a patch that carries the field named here. */
  fill?: { on: string; run: (doc: Record<string, unknown>) => Promise<Record<string, unknown>> };
  /** A reason to refuse a patch because a running playlist plays what it changes (the route answers 409), or null. */
  blockPatch?: (id: string, next: Record<string, unknown>) => string | null;
  /** A reason to refuse a delete because a running playlist plays the item (the route answers 409), or null. */
  blockDelete?: (id: string) => string | null;
  /** Gives the document that a patch stores its last form, from the one it replaces (a clip drops the thumbnails of an In or camera it left). */
  beforePatchSave?: (cur: Doc, next: Doc) => Doc;
  /** Runs after a create or a patch is stored, with the stored document (a clip or a playlist queues its thumbnails). */
  afterStore?: (doc: Doc) => void;
  /** Runs after a create only (not a patch), with the stored document. */
  afterCreate?: (doc: Doc) => void;
  /** Runs on a list read, with the documents that are answered (queues the thumbnails that are missing). */
  onList?: (docs: Doc[]) => void;
  /** Runs after a patch is stored, to hand it to the runs that use it. */
  afterPatch?: (id: string) => Promise<void>;
}

type Entries = { entryId?: string }[];

export async function libraryRoutes(app: FastifyInstance, opts: { db: Db; runs?: RunningPlaylists; connections?: Connections; thumbnails?: Thumbnails; libraryChanged?: LibraryNotify; clipCreated?: (groupId: string, inT: string) => void }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const docs = opts.db.docs as unknown as DocumentScope<Doc>;
  const runs = opts.runs ?? new RunningPlaylists();

  /** Tell the clients of the group that saved lists changed (ADR-0025). Call it after the write. */
  const changed = (groupId: unknown, ...lists: LibraryList[]) => opts.libraryChanged?.(String(groupId), lists);
  /** A write of one document: its own list, and the tag list too when the clip's tags differ from before. */
  const noticeOf = (kind: Resource['kind'], doc: Record<string, unknown>, before?: Record<string, unknown>) =>
    changed(doc['groupId'], LIST_OF[kind], ...(kind === 'clip' && tagKey(before) !== tagKey(doc) ? ['tags' as const] : []));

  const rangeCheck: Check = (b) =>
    BigInt(b['outT'] as string) > BigInt(b['inT'] as string) ? null : 'outT must be after inT';

  /** A playlist can only hold clips that exist. */
  const itemsCheck: Check = async (b) => {
    const entryIds = (b['items'] as Entries).flatMap((i) => (i.entryId === undefined ? [] : [i.entryId]));
    if (new Set(entryIds).size !== entryIds.length) return 'an entryId is used by more than one entry';
    const ids = [...new Set((b['items'] as { clipId: string }[]).map((i) => i.clipId))];
    for (const id of ids) {
      try {
        const clip = await docs.get(id);
        if (clip.type !== 'clip') return `${id} is not a clip`;
      } catch (err) {
        if (isNotFound(err)) return `clip ${id} does not exist`;
        throw err;
      }
    }
    return null;
  };

  /** Every entry has an id: one that was sent is kept, one without gets a new one. */
  const withEntryIds = (b: Record<string, unknown>): Record<string, unknown> =>
    Array.isArray(b['items']) ? { ...b, items: (b['items'] as Entries).map((i) => (i.entryId ? i : { ...i, entryId: randomUUID() })) } : b;

  /**
   * ADR-0022: an entry that arrives with no `audioChannels` gets a copy of its clip's list when the clip has one, else none when the entry or its
   * clip has audio off (no lookup), else all of its camera's channels (at most 8). When the camera cannot be read the field stays absent and the save goes on; the reading rule then applies.
   */
  const withAudioChannels = async (b: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (!Array.isArray(b['items'])) return b;
    const items = b['items'] as { clipId: string; streamId?: string; audio?: boolean; audioChannels?: number[] }[];
    if (items.every((i) => i.audioChannels !== undefined)) return b;
    const tams = opts.connections ? await opts.connections.clientForGroup(String(b['groupId'])).catch(() => undefined) : undefined;
    const clips = new Map<string, Promise<Doc | null>>();
    const clipOf = (id: string) => {
      let c = clips.get(id);
      if (!c) clips.set(id, (c = docs.get(id).then((d) => (d.type === 'clip' ? d : null), () => null)));
      return c;
    };
    const channels = new Map<string, Promise<number[] | null>>();
    const channelsOf = (streamId: string) => {
      let c = channels.get(streamId);
      if (!c) channels.set(streamId, (c = tams ? streamChannels(tams, streamId).then((l) => (l ? l.map((x) => x.index).slice(0, 8) : null)) : Promise.resolve(null)));
      return c;
    };
    const filled = await Promise.all(items.map(async (i) => {
      if (i.audioChannels !== undefined) return i;
      if (i.audio === false) return { ...i, audioChannels: [] };
      const clip = await clipOf(i.clipId);
      if (clip && Array.isArray(clip['audioChannels'])) return { ...i, audioChannels: clip['audioChannels'] as number[] };
      if (clip && clip['audio'] === false) return { ...i, audioChannels: [] };
      const streamId = (clip?.['imported'] ? undefined : i.streamId) ?? (clip ? String(clip['streamId']) : undefined);
      const all = streamId ? await channelsOf(streamId) : null;
      return all ? { ...i, audioChannels: all } : i;
    }));
    return { ...b, items: filled };
  };

  /** Deleting a clip takes it out of every playlist that held it. Answers whether one did. */
  const dropClipFromPlaylists = async (clipId: string) => {
    let dropped = false;
    const res = await docs.find({ selector: { type: 'playlist', createdAt: { $gt: null } }, limit: 1000 });
    for (const p of res.docs) {
      const items = (p['items'] as { clipId: string }[]) ?? [];
      if (!items.some((i) => i.clipId === clipId)) continue;
      try {
        await docs.insert({ ...p, items: items.filter((i) => i.clipId !== clipId), updatedAt: new Date().toISOString() });
        dropped = true;
      } catch (err) {
        if (!isConflict(err)) throw err; // someone else edited it; their copy is newer, so skip
      }
    }
    return dropped;
  };

  const nextClipNumber = (groupId: string) => nextNumber(docs as unknown as DocumentScope<Record<string, unknown>>, groupId);

  const thumbnails = opts.thumbnails;
  /** A clip made or changed queues the image of its own camera (a no-op when it has one for this In, or when there is no Strom). */
  const queueClip = (c: Doc) => {
    if (!hasMarker(c, String(c['streamId']), String(c['inT']))) thumbnails?.enqueue(c._id, String(c['streamId']));
  };
  /** An entry with its own camera queues the image of that camera on its clip. The entry that follows the clip's camera needs nothing. */
  const queuePlaylist = (p: Doc) => {
    for (const i of (p['items'] as { clipId: string; streamId?: string }[] | undefined) ?? []) {
      if (i.streamId) thumbnails?.enqueue(i.clipId, i.streamId, false);
    }
  };

  /**
   * When the last clip of an imported stream is deleted, the stream goes from the group's store (ADR-0020 as amended by the owner's decision
   * on #234). Only a flow with the imported marker is deleted (the client refuses any other). The clip is already gone, so a store that
   * cannot be reached is logged and does not fail the delete.
   */
  const dropImportedStream = async (clip: Doc) => {
    const streamId = clip['streamId'];
    if (typeof streamId !== 'string' || !opts.connections) return;
    try {
      const tams = await opts.connections.clientForGroup(String(clip['groupId']));
      if (tams) await deleteStreamIfUnused(tams, docs, streamId);
    } catch (err) {
      app.log.warn({ err, streamId }, 'could not delete the imported stream from the store');
    }
  };

  const resources: Resource[] = [
    { kind: 'mark', path: '/marks', input: markInput, patch: markPatch, output: markSchema, filters: ['groupId'] },
    { kind: 'clip', path: '/clips', input: clipInput, patch: clipPatch, output: clipSchema, filters: ['groupId', 'streamId'], check: rangeCheck,
      beforeInsert: async (b) => ({ ...b, number: await nextClipNumber(b['groupId'] as string) }),
      // The entry that is playing cannot lose its clip. Otherwise the clip goes from the playlists and the runs using it rebuild their queues.
      blockDelete: (id) => (runs.playingClip(id) ? 'The clip is playing in a playlist. Stop the playlist or wait until the clip has played.' : null),
      beforePatchSave: (cur, next) => pruneThumbs(cur, next),
      afterStore: queueClip,
      // A clip made from the replay set's waiting In point uses it up (ADR-0025), whoever saved it.
      afterCreate: (c) => opts.clipCreated?.(String(c['groupId']), String(c['inT'])),
      onList: (list) => list.forEach(queueClip),
      cascadeDelete: async (id, doc) => [
        ...((await dropClipFromPlaylists(id)) ? ['playlists' as const] : []),
        ...(tagKey(doc) !== tagKey(undefined) ? ['tags' as const] : []),
      ],
      afterDelete: async (id, doc) => { await runs.refresh({ clipId: id }); await dropImportedStream(doc); },
      afterPatch: (id) => runs.refresh({ clipId: id }) },
    { kind: 'playlist', path: '/playlists', input: playlistInput, patch: playlistPatch, output: playlistSchema, filters: ['groupId'], check: itemsCheck, prepare: withEntryIds, fill: { on: 'items', run: withAudioChannels },
      // #308, #330: a new playlist starts from a copy of the system defaults; a patch changes only the settings it names.
      beforeInsert: async (b) => ({
        ...b,
        audioTransition: { ...(await readSystemDefaults(opts.db)), ...(b['audioTransition'] as object | undefined) },
        videoTransition: { ...(await readVideoDefaults(opts.db)), ...(b['videoTransition'] as object | undefined) },
      }),
      mergePatch: (cur, patch) => {
        const merged = { ...patch };
        for (const key of ['audioTransition', 'videoTransition']) {
          if (patch[key]) merged[key] = { ...(cur[key] as object | undefined), ...(patch[key] as object) };
        }
        return merged;
      },
      afterStore: queuePlaylist,
      onList: (list) => list.forEach(queuePlaylist),
      // A save that drops the entry on air changes nothing. Any other save reaches the run.
      blockPatch: (id, next) => (runs.blockedBy(id, (next['items'] as Entries).map((i) => i.entryId!)) ? 'The entry that is playing cannot be removed from the playlist.' : null),
      afterPatch: (id) => runs.refresh({ playlistId: id }) },
  ];

  // ---- tags of a group ----

  const tagParams = z.object({ groupId: z.string().min(1).max(100), name: z.string().min(1).max(50) });
  const groupParams = z.object({ groupId: z.string().min(1).max(100) });

  const clipsOf = async (groupId: string): Promise<Doc[]> =>
    (await docs.find({ selector: { type: 'clip', groupId, createdAt: { $gt: null } }, limit: 100000 })).docs;
  const storedTags = async (groupId: string): Promise<{ doc?: Doc; names: string[] }> => {
    try {
      const doc = await docs.get(tagListId(groupId));
      return { doc, names: (doc['names'] as string[]) ?? [] };
    } catch (err) {
      if (isNotFound(err)) return { names: [] };
      throw err;
    }
  };
  const saveTags = async (groupId: string, cur: Doc | undefined, names: string[]) =>
    docs.insert({ ...(cur ?? { _id: tagListId(groupId) }), names, type: 'taglist' } as unknown as Doc);
  /** The stored names plus any tag a clip carries, with the number of clips for each. Counted here, not by the database. */
  const tagsOf = async (groupId: string) => {
    const counts = new Map<string, number>();
    for (const n of (await storedTags(groupId)).names) counts.set(n, 0);
    for (const c of await clipsOf(groupId)) {
      for (const t of new Set((c['tags'] as string[] | undefined) ?? [])) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
  };
  /** Rewrites the tags of every clip that carries `from`: to `to`, or just removed when `to` is null. */
  const retag = (tags: string[], from: string, to: string | null) =>
    [...new Set(tags.flatMap((t) => (t === from ? (to === null ? [] : [to]) : [t])))];
  /** Answers whether a clip was rewritten. */
  const retagClips = async (groupId: string, from: string, to: string | null) => {
    let rewritten = false;
    for (const listed of await clipsOf(groupId)) {
      if (!((listed['tags'] as string[] | undefined) ?? []).includes(from)) continue;
      // Read the document itself: it carries the `_attachments` stubs (the thumbnails), which a write must send back or CouchDB deletes the images.
      let c: Doc = await docs.get(listed._id);
      for (let attempt = 0; attempt < 5; attempt++) {
        const tags = (c['tags'] as string[] | undefined) ?? [];
        if (!tags.includes(from)) break;
        try {
          await docs.insert({ ...c, tags: retag(tags, from, to), updatedAt: new Date().toISOString() });
          rewritten = true;
          break;
        } catch (err) {
          if (!isConflict(err) || attempt === 4) throw err;
          c = await docs.get(c._id); // edited meanwhile: work from the newer copy
        }
      }
    }
    return rewritten;
  };

  r.get('/groups/:groupId/tags', {
    schema: { tags: ['library'], params: groupParams, response: { 200: z.array(tagSchema) } },
  }, async (req) => tagsOf(req.params.groupId));

  r.post('/groups/:groupId/tags', {
    schema: { tags: ['library'], params: groupParams, body: z.object({ name: tagNameSchema }), response: { 201: tagSchema, 409: error } },
  }, async (req, reply) => {
    const { groupId } = req.params;
    const { name } = req.body;
    if ((await tagsOf(groupId)).some((t) => t.name === name)) return reply.code(409).send({ error: 'that tag exists' });
    for (let attempt = 0; attempt < 5; attempt++) {
      const { doc, names } = await storedTags(groupId);
      try {
        await saveTags(groupId, doc, [...names, name]);
        changed(groupId, 'tags');
        return reply.code(201).send({ name, count: 0 });
      } catch (err) {
        if (!isConflict(err)) throw err;
      }
    }
    return reply.code(409).send({ error: 'conflict, retry' });
  });

  r.patch('/groups/:groupId/tags/:name', {
    schema: { tags: ['library'], params: tagParams, body: z.object({ name: tagNameSchema }), response: { 200: tagSchema, 404: error, 409: error } },
  }, async (req, reply) => {
    const { groupId, name: from } = req.params;
    const to = req.body.name;
    const all = await tagsOf(groupId);
    const cur = all.find((t) => t.name === from);
    if (!cur) return reply.code(404).send({ error: 'no such tag' });
    if (to === from) return cur;
    if (all.some((t) => t.name === to)) return reply.code(409).send({ error: 'a tag with that name exists' });
    for (let attempt = 0; attempt < 5; attempt++) {
      const { doc, names } = await storedTags(groupId);
      try {
        await saveTags(groupId, doc, names.map((n) => (n === from ? to : n)));
        break;
      } catch (err) {
        if (!isConflict(err) || attempt === 4) throw err;
      }
    }
    changed(groupId, 'tags', ...((await retagClips(groupId, from, to)) ? ['clips' as const] : []));
    return { name: to, count: cur.count };
  });

  r.delete('/groups/:groupId/tags/:name', {
    schema: { tags: ['library'], params: tagParams, response: { 204: z.null(), 404: error, 409: error } },
  }, async (req, reply) => {
    const { groupId, name } = req.params;
    if (!(await tagsOf(groupId)).some((t) => t.name === name)) return reply.code(404).send({ error: 'no such tag' });
    for (let attempt = 0; attempt < 5; attempt++) {
      const { doc, names } = await storedTags(groupId);
      if (!doc) break;
      try {
        await saveTags(groupId, doc, names.filter((n) => n !== name));
        break;
      } catch (err) {
        if (!isConflict(err) || attempt === 4) throw err;
      }
    }
    changed(groupId, 'tags', ...((await retagClips(groupId, name, null)) ? ['clips' as const] : []));
    return reply.code(204).send(null);
  });

  /** "Save as": a new playlist in the same group with the same entries. */
  r.post('/playlists/:id/copy', {
    schema: { tags: ['library'], params: idParams, body: playlistCopyInput, response: { 201: playlistSchema, 404: error } },
  }, async (req, reply) => {
    let cur: Doc;
    try {
      cur = await docs.get(req.params.id);
    } catch (err) {
      if (isNotFound(err)) return reply.code(404).send({ error: 'not found' });
      throw err;
    }
    if (cur.type !== 'playlist') return reply.code(404).send({ error: 'not found' });
    const now = new Date().toISOString();
    const { _rev: _r, ...rest } = cur;
    const doc = { ...rest, name: req.body.name, items: (withEntryIds({ items: structuredClone(cur['items'] ?? []) })['items']), _id: `playlist:${randomUUID()}`, createdAt: now, updatedAt: now } as unknown as Doc;
    const saved = await docs.insert(doc);
    noticeOf('playlist', doc);
    return reply.code(201).send(toApi({ ...doc, _rev: saved.rev }) as never);
  });

  /** A mark's empty name means no name: the key is left out of the saved document, not stored as an empty string. */
  const noEmptyName = <T extends Record<string, unknown>>(kind: string, doc: T): T => {
    if (kind !== 'mark' || doc['name'] !== '') return doc;
    const { name: _name, ...rest } = doc;
    return rest as T;
  };

  const bad = (reply: FastifyReply, message: string) => reply.code(400).send({ error: message });

  /** A clip's thumbnail: the image kept on its document for a camera (default: the clip's own), with a validator taken from the marker. */
  r.get('/clips/:id/thumbnail', {
    schema: { tags: ['library'], params: idParams, querystring: z.object({ streamId: z.string().min(1).max(100).optional() }), response: { 200: z.any(), 304: z.any(), 404: error } },
  }, async (req, reply) => {
    let clip: Doc;
    try {
      clip = await docs.get(req.params.id);
    } catch (err) {
      if (isNotFound(err)) return reply.code(404).send({ error: 'not found' });
      throw err;
    }
    if (clip.type !== 'clip') return reply.code(404).send({ error: 'not found' });
    const streamId = req.query.streamId ?? String(clip['streamId']);
    const marker = (clip['thumbs'] as ThumbMarkers | undefined)?.[streamId];
    if (!marker || marker.state !== 'image' || marker.inT !== clip['inT']) return reply.code(404).send({ error: 'no thumbnail' });
    // The image is fixed by the In and the camera, so they are the validator: it changes only when a new image is made for another In.
    const etag = `"${marker.inT}-${streamId}"`;
    reply.header('etag', etag).header('cache-control', 'private, no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    try {
      const bytes = await docs.attachment.get(clip._id, thumbName(streamId));
      return reply.type('image/jpeg').send(bytes);
    } catch (err) {
      if (isNotFound(err)) return reply.code(404).send({ error: 'no thumbnail' });
      throw err;
    }
  });

  for (const res of resources) {
    const tags = ['library'];
    const filterShape = Object.fromEntries(res.filters.map((f) => [f, z.string().optional()]));

    r.get(res.path, {
      schema: {
        tags,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(1000).default(200), ...filterShape }),
        response: { 200: z.array(res.output) },
      },
    }, async (req) => {
      const { limit, ...filters } = req.query as Record<string, string | number | undefined>;
      const selector: MangoSelector = { type: res.kind, createdAt: { $gt: null } };
      for (const f of res.filters) {
        const v = filters[f];
        if (v !== undefined) selector[f] = v;
      }
      const found = await docs.find({ selector, sort: [{ type: 'desc' }, { createdAt: 'desc' }], limit: limit as number });
      res.onList?.(found.docs);
      return found.docs.map(toApi);
    });

    r.post(res.path, {
      schema: { tags, body: res.input, response: { 201: res.output, 400: error, 409: error } },
    }, async (req, reply) => {
      const { id, ...body } = req.body as Record<string, unknown> & { id?: string };
      const problem = await res.check?.(body);
      if (problem) return bad(reply, problem);
      const now = new Date().toISOString();
      const made = (await res.beforeInsert?.(body)) ?? body;
      const prepared = res.prepare?.(made) ?? made;
      const full = noEmptyName(res.kind, res.fill ? await res.fill.run(prepared) : prepared);
      const doc = { ...full, _id: id ?? `${res.kind}:${randomUUID()}`, type: res.kind, createdAt: now, updatedAt: now } as Doc;
      try {
        const saved = await docs.insert(doc);
        noticeOf(res.kind, doc);
        res.afterStore?.(doc);
        res.afterCreate?.(doc);
        return reply.code(201).send(toApi({ ...doc, _rev: saved.rev }));
      } catch (err) {
        if (isConflict(err)) return reply.code(409).send({ error: 'that id is taken' });
        throw err;
      }
    });

    r.get(`${res.path}/:id`, {
      schema: { tags, params: idParams, response: { 200: res.output, 404: error } },
    }, async (req, reply) => {
      try {
        const doc = await docs.get(req.params.id);
        if (doc.type !== res.kind) return reply.code(404).send({ error: 'not found' });
        return toApi(doc);
      } catch (err) {
        if (isNotFound(err)) return reply.code(404).send({ error: 'not found' });
        throw err;
      }
    });

    r.patch(`${res.path}/:id`, {
      schema: { tags, params: idParams, body: res.patch, response: { 200: res.output, 400: error, 404: error, 409: error } },
    }, async (req, reply) => {
      const { rev, ...patch } = req.body as Record<string, unknown> & { rev?: string };
      try {
        const cur = await docs.get(req.params.id);
        if (cur.type !== res.kind) return reply.code(404).send({ error: 'not found' });
        if (rev !== undefined && rev !== cur._rev) return reply.code(409).send({ error: 'changed since it was read, reload and retry' });
        const merged = { ...cur, ...(res.mergePatch?.(cur, patch) ?? patch), updatedAt: new Date().toISOString() };
        const prepared = res.prepare?.(merged) ?? merged;
        const next = noEmptyName(res.kind, res.fill && res.fill.on in patch ? await res.fill.run(prepared) : prepared) as Doc;
        const problem = await res.check?.(next);
        if (problem) return bad(reply, problem);
        const blocked = res.blockPatch?.(cur._id, next);
        if (blocked) return reply.code(409).send({ error: blocked });
        const toSave = res.beforePatchSave?.(cur, next) ?? next;
        const saved = await docs.insert(toSave);
        noticeOf(res.kind, toSave, cur);
        // A mark can be moved to another group: the one it left hears of it too.
        if (cur['groupId'] !== toSave['groupId']) changed(cur['groupId'], LIST_OF[res.kind]);
        res.afterStore?.(toSave);
        // The run that plays this takes the save before the answer, so a 200 means Strom has the new queue.
        await res.afterPatch?.(cur._id);
        return toApi({ ...toSave, _rev: saved.rev });
      } catch (err) {
        if (isNotFound(err)) return reply.code(404).send({ error: 'not found' });
        if (isConflict(err)) return reply.code(409).send({ error: 'conflict, retry' });
        throw err;
      }
    });

    r.delete(`${res.path}/:id`, {
      schema: { tags, params: idParams, response: { 204: z.null(), 404: error, 409: error } },
    }, async (req, reply) => {
      try {
        const cur = await docs.get(req.params.id);
        if (cur.type !== res.kind) return reply.code(404).send({ error: 'not found' });
        const blocked = res.blockDelete?.(cur._id);
        if (blocked) return reply.code(409).send({ error: blocked });
        await docs.destroy(cur._id, cur._rev!);
        const also = (await res.cascadeDelete?.(cur._id, cur)) ?? [];
        changed(cur['groupId'], LIST_OF[res.kind], ...also);
        await res.afterDelete?.(cur._id, cur);
        return reply.code(204).send(null);
      } catch (err) {
        if (isNotFound(err)) return reply.code(404).send({ error: 'not found' });
        if (isConflict(err)) return reply.code(409).send({ error: 'conflict, retry' });
        throw err;
      }
    });
  }
}
