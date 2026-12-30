import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import { graphicInput, graphicPatch, graphicSchema, type GraphicDoc } from '../db/graphic-types.js';
import { isConflict, type Db } from '../db/index.js';
import type { ReplaySetDoc } from '../db/replay-set-types.js';
import { graphicAddressError } from '../lib/graphic-address.js';
import { loadGraphic } from '../lib/graphics-store.js';
import { serialised } from '../lib/take.js';
import type { Services } from '../services.js';
import { flowOf, listFlows, stromFailed } from './playback.js';

const error = z.object({ error: z.string() });
const idParams = z.object({ id: z.string().min(1) });

const toApi = ({ _id, _rev: _r, type: _t, ...rest }: GraphicDoc) => ({ id: _id, ...rest });
const inUse = (set: ReplaySetDoc) => `The graphic is in use by the running replay "${set.name}". Stop that replay first.`;

/** The graphics list of the installation. */
export async function graphicsRoutes(app: FastifyInstance, opts: { db: Db; services: Services }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const docs = opts.db.docs as unknown as DocumentScope<GraphicDoc>;
  const sets = opts.db.docs as unknown as DocumentScope<ReplaySetDoc>;
  const { strom } = opts.services;

  r.get('/graphics', { schema: { tags: ['graphics'], response: { 200: z.array(graphicSchema) } } }, async () => {
    const found = await docs.find({ selector: { type: 'graphic', createdAt: { $gt: null } }, sort: [{ type: 'desc' }, { createdAt: 'desc' }], limit: 500 });
    return found.docs.map(toApi);
  });

  r.post('/graphics', {
    schema: { tags: ['graphics'], description: 'Save a graphic: a name and an `http(s)` address (not `localhost` or a private, loopback or link-local IP), or a PNG, JPEG, GIF or WebP `data:` image of at most 512 KB.', body: graphicInput, response: { 201: graphicSchema, 400: error } },
  }, async (req, reply) => {
    const refused = graphicAddressError(req.body.address);
    if (refused) return reply.code(400).send({ error: refused });
    const now = new Date().toISOString();
    const doc: GraphicDoc = { _id: `gfx-${randomUUID().slice(0, 8)}`, type: 'graphic', name: req.body.name, address: req.body.address, createdAt: now, updatedAt: now };
    await docs.insert(doc);
    return reply.code(201).send(toApi(doc));
  });

  r.get('/graphics/:id', { schema: { tags: ['graphics'], params: idParams, response: { 200: graphicSchema, 404: error } } }, async (req, reply) => {
    const doc = await loadGraphic(opts.db, req.params.id);
    return doc ? toApi(doc) : reply.code(404).send({ error: 'not found' });
  });

  r.patch('/graphics/:id', {
    schema: { tags: ['graphics'], description: 'Change a graphic\'s name or address. A replay that is running keeps the address it started with.', params: idParams, body: graphicPatch, response: { 200: graphicSchema, 400: error, 404: error, 409: error } },
  }, async (req, reply) => {
    const cur = await loadGraphic(opts.db, req.params.id);
    if (!cur) return reply.code(404).send({ error: 'not found' });
    const { name, address } = req.body;
    const refused = address === undefined ? null : graphicAddressError(address);
    if (refused) return reply.code(400).send({ error: refused });
    const next: GraphicDoc = { ...cur, ...(name !== undefined ? { name } : {}), ...(address !== undefined ? { address } : {}), updatedAt: new Date().toISOString() };
    try {
      await docs.insert(next);
    } catch (err) {
      if (isConflict(err)) return reply.code(409).send({ error: 'conflict, retry' });
      throw err;
    }
    return toApi(next);
  });

  r.delete('/graphics/:id', {
    schema: { tags: ['graphics'], description: 'Delete a graphic. Refused (409) while a running replay uses it; otherwise it is also taken off the layers of the replay sets that use it.', params: idParams, response: { 204: z.null(), 404: error, 409: error, 502: error } },
  }, async (req, reply) => {
    const id = req.params.id;
    const graphic = await loadGraphic(opts.db, id);
    if (!graphic) return reply.code(404).send({ error: 'not found' });
    const uses = (s: ReplaySetDoc) => s.dsk1 === id || s.dsk2 === id;
    const users = (await sets.find({ selector: { type: 'replay-set' }, limit: 10_000 })).docs.filter(uses);
    const running = async (set: ReplaySetDoc) => (strom ? flowOf(await listFlows(strom), set._id) !== undefined : false);
    try {
      // All are looked at before any is changed, so a refused delete changes nothing.
      for (const set of users) if (await running(set)) return reply.code(409).send({ error: inUse(set) });
      for (const user of users) {
        // In the replay's queue, so a start of it is either before this (and seen as running) or after (and reads the set without the graphic).
        const refused = await serialised(user._id, async () => {
          if (await running(user)) return inUse(user);
          for (let attempt = 0; ; attempt++) {
            const cur = await sets.get(user._id);
            if (!uses(cur)) return null;
            const { dsk1, dsk2, ...rest } = cur;
            try {
              await sets.insert({ ...rest, ...(dsk1 && dsk1 !== id ? { dsk1 } : {}), ...(dsk2 && dsk2 !== id ? { dsk2 } : {}), updatedAt: new Date().toISOString() });
              return null;
            } catch (err) {
              if (!isConflict(err) || attempt >= 2) throw err;
            }
          }
        });
        if (refused) return reply.code(409).send({ error: refused });
      }
    } catch (err) {
      return reply.code(502).send({ error: stromFailed(err) });
    }
    await docs.destroy(graphic._id, graphic._rev!);
    return reply.code(204).send(null);
  });
}
