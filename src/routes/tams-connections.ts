import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Connections } from '../lib/tams-connections.js';

const error = z.object({ error: z.string() });
const idParams = z.object({ id: z.string().min(1) });
const view = z.object({
  id: z.string(),
  name: z.string(),
  gatewayUrl: z.string(),
  oscServiceId: z.string(),
  readOnly: z.boolean(),
  createdAt: z.string().nullable(),
});
const name = z.string().trim().min(1).max(100);

/** TAMS connections (ADR-0009): the stores Open Replay can read, chosen in the Studio. */
export async function tamsConnectionRoutes(app: FastifyInstance, opts: { connections: Connections }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { connections } = opts;

  r.get('/tams-connections', {
    schema: { tags: ['tams-connections'], description: 'The stores Open Replay can read. The Default comes from the environment and is read-only.', response: { 200: z.object({ connections: z.array(view) }) } },
  }, async () => ({ connections: await connections.list() }));

  r.post('/tams-connections', {
    schema: {
      tags: ['tams-connections'],
      description: 'Add a store. Only an HTTPS OSC gateway address is accepted: it is read with the backend\'s own OSC token, and no secret is stored.',
      body: z.object({ name, gatewayUrl: z.string().min(1).max(500), oscServiceId: z.string().regex(/^[a-z0-9-]{1,64}$/).optional() }),
      response: { 201: view, 400: error, 409: error },
    },
  }, async (req, reply) => {
    const made = await connections.create(req.body);
    if ('error' in made) return reply.code(made.status as 400 | 409).send({ error: made.error });
    return reply.code(201).send(made.view);
  });

  r.patch('/tams-connections/:id', {
    schema: { tags: ['tams-connections'], description: 'Rename a store. Its address does not change: add a new connection for another gateway.', params: idParams, body: z.object({ name }), response: { 200: view, 400: error, 404: error, 409: error } },
  }, async (req, reply) => {
    const done = await connections.rename(req.params.id, req.body.name);
    if ('error' in done) return reply.code(done.status as 400 | 404 | 409).send({ error: done.error });
    return done.view;
  });

  r.delete('/tams-connections/:id', {
    schema: { tags: ['tams-connections'], description: 'Remove a store. Refused while replays are made on it.', params: idParams, response: { 204: z.null(), 400: error, 404: error, 409: error } },
  }, async (req, reply) => {
    const done = await connections.remove(req.params.id);
    if ('error' in done) return reply.code(done.status as 400 | 404 | 409).send({ error: done.error });
    return reply.code(204).send(null);
  });

  r.post('/tams-connections/:id/test', {
    schema: {
      tags: ['tams-connections'],
      description: 'Read one flow of the store to see that it answers and accepts the token.',
      params: idParams,
      response: { 200: z.object({ ok: z.boolean(), latencyMs: z.number().optional(), error: z.string().optional() }), 404: error },
    },
  }, async (req, reply) => {
    const found = await connections.get(req.params.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    const client = await connections.clientFor(req.params.id);
    if (!client) return { ok: false, error: 'No OSC access token is set on the backend, so no store can be read.' };
    const started = Date.now();
    try {
      await client.get('/flows?limit=1');
      return { ok: true, latencyMs: Date.now() - started };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}
