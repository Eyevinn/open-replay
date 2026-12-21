import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { ImportRefused, MediaImports } from '../lib/media-import.js';
import type { StorageConnections } from '../lib/storage-connections.js';
import type { Connections } from '../lib/tams-connections.js';
import type { Services } from '../services.js';

const jobSchema = z.object({
  jobId: z.string(),
  groupId: z.string(),
  /** The storage connection the file is read from, and its name. */
  connectionId: z.string(),
  connectionName: z.string().optional(),
  /** The object key and the file name the clip is named after. */
  key: z.string(),
  fileName: z.string(),
  state: z.enum(['waiting', 'downloading', 'importing', 'finished', 'failed']),
  /** 0 to 1: the download is the first half; the real-time import reports 0.5 until it is done. */
  progress: z.number().min(0).max(1),
  bytes: z.number().optional(),
  totalBytes: z.number().optional(),
  error: z.string().optional(),
  /** A finished job: the stream in the group's store and the clip that covers it. */
  streamId: z.string().optional(),
  clipId: z.string().optional(),
});

const startBody = z.object({
  connectionId: z.string().trim().min(1).max(200),
  key: z.string().min(1).max(1024).refine((k) => !k.endsWith('/'), 'The key must name a file, not a folder.'),
});

/**
 * Importing a file from an S3 connection as a clip (#238): a job that has Strom download the object, plays it into the group's store and makes one
 * clip that covers it (see `lib/media-import.ts`). One import runs at a time; the others wait. Jobs live in memory; the clip is kept.
 */
export async function mediaImportRoutes(app: FastifyInstance, opts: { db: Db; services: Services; connections: Connections; storage: StorageConnections }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const docs = opts.db.docs as unknown as DocumentScope<Record<string, unknown>>;
  const { strom, stromEvents } = opts.services;
  const error = z.object({ error: z.string() });
  const imports = strom && stromEvents
    ? new MediaImports(strom, {
      events: stromEvents, storage: opts.storage, docs, tamsFor: (g) => opts.connections.clientForGroup(g),
      encoderPreference: opts.services.encoderPreference, oscAccessToken: opts.services.oscAccessToken,
      ...(opts.services.importTiming ? { timing: opts.services.importTiming } : {}), warn: (m) => app.log.warn(m),
    })
    : undefined;
  // A restart leaves no downloaded file behind. Not awaited: the cleanup never throws and must not block the start.
  void imports?.cleanAll();

  r.post('/groups/:groupId/imports', {
    schema: {
      tags: ['imports'],
      description: 'Starts an import of one file from a storage connection into a group (a replay). Strom downloads the object from a short-lived signed URL, plays it once in real time into the group\'s store (the size of the group\'s first camera, the export\'s encoder, the file\'s own frame rate) and one clip, named after the file, covers it; the clip has `imported: true`. A failed or cancelled job makes no clip and deletes what it wrote. One import runs at a time.',
      params: z.object({ groupId: z.string().min(1).max(100) }),
      body: startBody,
      response: { 202: jobSchema, 404: error, 409: error, 422: error, 503: error },
    },
  }, async (req, reply) => {
    if (!imports) return reply.code(503).send({ error: 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to import files.' });
    const { groupId } = req.params;
    const set = await docs.get(groupId).catch(() => null);
    if (!set || set['type'] !== 'replay-set') return reply.code(404).send({ error: 'No such replay.' });
    if (!(await opts.connections.clientForGroup(groupId))) return reply.code(503).send({ error: 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to import files.' });
    const conn = await opts.storage.get(req.body.connectionId);
    if (!conn) return reply.code(422).send({ error: 'No such storage connection.' });
    if (!req.body.key.startsWith(conn.prefix)) return reply.code(422).send({ error: `The file must be under the connection's folder (${conn.prefix || '/'}).` });
    try {
      return reply.code(202).send(imports.start({ groupId, connectionId: conn.id, key: req.body.key }));
    } catch (err) {
      if (err instanceof ImportRefused) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  });

  r.get('/imports', {
    schema: { tags: ['imports'], description: 'The import jobs, oldest first, so the Studio can rebuild its list after a reload. `groupId` narrows it to one group.', querystring: z.object({ groupId: z.string().min(1).optional() }), response: { 200: z.array(jobSchema) } },
  }, async (req) => imports?.list(req.query.groupId) ?? []);

  r.get('/imports/:jobId', {
    schema: { tags: ['imports'], params: z.object({ jobId: z.string().min(1) }), response: { 200: jobSchema, 404: error } },
  }, async (req, reply) => imports?.get(req.params.jobId) ?? reply.code(404).send({ error: 'No such import.' }));

  r.post('/imports/:jobId/cancel', {
    schema: { tags: ['imports'], description: 'Cancels a waiting or running import. It ends `failed` with "The import was cancelled.", makes no clip and deletes what it wrote.', params: z.object({ jobId: z.string().min(1) }), response: { 200: jobSchema, 404: error, 409: error } },
  }, async (req, reply) => {
    const job = imports?.get(req.params.jobId);
    if (!job) return reply.code(404).send({ error: 'No such import.' });
    if (!(await imports!.cancel(job.jobId))) return reply.code(409).send({ error: 'The import has ended already.' });
    return imports!.get(job.jobId)!;
  });

  r.delete('/imports/:jobId', {
    schema: { tags: ['imports'], description: 'Drops a finished or failed import from the list. The clip stays. A running import is cancelled first (`409` until then).', params: z.object({ jobId: z.string().min(1) }), response: { 204: z.null(), 404: error, 409: error } },
  }, async (req, reply) => {
    try {
      if (!imports?.remove(req.params.jobId)) return reply.code(404).send({ error: 'No such import.' });
    } catch (err) {
      if (err instanceof ImportRefused) return reply.code(409).send({ error: err.message });
      throw err;
    }
    return reply.code(204).send(null);
  });
}
