import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { StorageConnections } from '../lib/storage-connections.js';

const error = z.object({ error: z.string() });
const idParams = z.object({ id: z.string().min(1) });

/** What a connection looks like in a reply. It has no secret key, only whether one is set. */
const view = z.object({
  id: z.string(),
  name: z.string(),
  endpoint: z.string(),
  useSsl: z.boolean(),
  region: z.string(),
  accessKey: z.string(),
  secretKeySet: z.boolean(),
  bucket: z.string(),
  prefix: z.string(),
  createdAt: z.string(),
});

const fields = {
  name: z.string().trim().min(1).max(100),
  endpoint: z.string().trim().min(1).max(300),
  useSsl: z.boolean(),
  region: z.string().trim().regex(/^[a-zA-Z0-9-]{1,40}$/, 'The region is letters, digits and dashes, for example us-east-1.'),
  accessKey: z.string().trim().min(1).max(200),
  secretKey: z.string().min(1).max(500),
  bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'The bucket name is 3 to 63 characters: lower-case letters, digits, dots and dashes.'),
  prefix: z.string().trim().max(200),
};

/** Storage connections: the S3-compatible buckets Open Replay can write to. The secret key goes in on create and edit and is never returned. */
export async function storageConnectionRoutes(app: FastifyInstance, opts: { storage: StorageConnections }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { storage } = opts;

  r.get('/storage-connections', {
    schema: { tags: ['storage-connections'], description: 'The buckets Open Replay can write to. A secret key is never returned: `secretKeySet` says whether one is stored.', response: { 200: z.object({ connections: z.array(view) }) } },
  }, async () => ({ connections: await storage.list() }));

  r.get('/storage-connections/:id', {
    schema: { tags: ['storage-connections'], description: 'One connection, without its secret key.', params: idParams, response: { 200: view, 404: error } },
  }, async (req, reply) => {
    const found = await storage.get(req.params.id);
    return found ?? reply.code(404).send({ error: 'not found' });
  });

  r.post('/storage-connections', {
    schema: {
      tags: ['storage-connections'],
      description: 'Add a bucket. The secret key is stored encrypted and never returned. A private, loopback or link-local endpoint is refused unless TRUSTED_STORAGE_HOSTS lists it.',
      body: z.object({ ...fields, useSsl: fields.useSsl.default(true), region: fields.region.default('us-east-1'), prefix: fields.prefix.default('') }),
      response: { 201: view, 400: error, 409: error, 503: error },
    },
  }, async (req, reply) => {
    const made = await storage.create(req.body);
    if ('error' in made) return reply.code(made.status as 400 | 409 | 503).send({ error: made.error });
    return reply.code(201).send(made.view);
  });

  r.patch('/storage-connections/:id', {
    schema: {
      tags: ['storage-connections'],
      description: 'Change a connection. Send only what changes; without `secretKey` the stored secret key is kept.',
      params: idParams,
      body: z.object(fields).partial(),
      response: { 200: view, 400: error, 404: error, 409: error, 503: error },
    },
  }, async (req, reply) => {
    const done = await storage.update(req.params.id, req.body);
    if ('error' in done) return reply.code(done.status as 400 | 404 | 409 | 503).send({ error: done.error });
    return done.view;
  });

  r.delete('/storage-connections/:id', {
    schema: { tags: ['storage-connections'], description: 'Remove a connection and its stored secret key.', params: idParams, response: { 204: z.null(), 404: error } },
  }, async (req, reply) => {
    const done = await storage.remove(req.params.id);
    if ('error' in done) return reply.code(done.status as 404).send({ error: done.error });
    return reply.code(204).send(null);
  });

  r.post('/storage-connections/:id/test', {
    schema: {
      tags: ['storage-connections'],
      description: 'Write a small object under the prefix and delete it, to see that the endpoint answers and the key may write.',
      params: idParams,
      response: { 200: z.object({ ok: z.boolean(), latencyMs: z.number().optional(), error: z.string().optional() }), 404: error },
    },
  }, async (req, reply) => {
    const result = await storage.test(req.params.id);
    return result ?? reply.code(404).send({ error: 'not found' });
  });

  r.get('/storage-connections/:id/objects', {
    schema: {
      tags: ['storage-connections'],
      description: 'Lists the objects of a connection under its prefix, one page at a time (ListObjectsV2, flat), so a file can be chosen for an import. `folder` narrows it to a path inside the prefix; pass `nextToken` back as `token` for the next page. Each `key` is the whole object key.',
      params: idParams,
      querystring: z.object({ folder: z.string().max(300).optional(), token: z.string().max(2000).optional(), max: z.coerce.number().int().min(1).max(1000).optional() }),
      response: {
        200: z.object({ prefix: z.string(), objects: z.array(z.object({ key: z.string(), size: z.number(), lastModified: z.string() })), nextToken: z.string().optional() }),
        400: error, 404: error, 409: error, 502: error,
      },
    },
  }, async (req, reply) => {
    const page = await storage.listObjects(req.params.id, { folder: req.query.folder, token: req.query.token, max: req.query.max });
    if ('error' in page) return reply.code(page.status as 400 | 404 | 409 | 502).send({ error: page.error });
    return page;
  });
}
