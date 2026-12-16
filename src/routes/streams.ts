import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listStreams } from '../lib/streams.js';
import type { Connections } from '../lib/tams-connections.js';
import type { Services } from '../services.js';

const streamSchema = z.object({
  id: z.string(),
  label: z.string(),
  tags: z.record(z.string()),
  format: z.string(),
  hasAudio: z.boolean(),
  channels: z.array(z.object({ index: z.number().int().nonnegative(), label: z.string() })),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  lagMs: z.number(),
});

export async function streamRoutes(app: FastifyInstance, opts: { services: Services; connections: Connections }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const error = z.object({ error: z.string() });

  r.get('/streams', {
    schema: {
      tags: ['store'],
      description: 'The recorded streams in a TAMS store: every flow that has segments, with its tags and extent. `connection` names the store (ADR-0009); without it, the Default one.',
      querystring: z.object({ connection: z.string().min(1).optional() }),
      response: { 200: z.array(streamSchema), 502: error, 503: error },
    },
  }, async (req, reply) => {
    const tams = await opts.connections.clientFor(req.query.connection);
    if (!tams) return reply.code(503).send({ error: req.query.connection ? 'That TAMS connection does not exist, or it is an OSC gateway and no OSC access token is set.' : 'Set TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to read a TAMS store.' });
    try {
      return await listStreams(tams);
    } catch (err) {
      return reply.code(502).send({ error: `The store could not be read: ${err instanceof Error ? err.message : String(err)}` });
    }
  });
}
