import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { allChannelNames, CHANNEL_NAME_MAX, setChannelName } from '../db/channel-names.js';
import type { Db } from '../db/index.js';
import { listStreams } from '../lib/streams.js';
import type { Connections } from '../lib/tams-connections.js';
import type { Services } from '../services.js';

const streamSchema = z.object({
  id: z.string(),
  label: z.string(),
  tags: z.record(z.string()),
  format: z.string(),
  hasAudio: z.boolean(),
  channels: z.array(z.object({ index: z.number().int().nonnegative(), label: z.string(), name: z.string().optional() })),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  lagMs: z.number(),
});

export async function streamRoutes(app: FastifyInstance, opts: { db: Db; services: Services; connections: Connections }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const error = z.object({ error: z.string() });

  r.get('/streams', {
    schema: {
      tags: ['store'],
      description: 'The recorded streams in a TAMS store: every flow that has segments, with its tags and extent. `connection` names the store (ADR-0009); without it, the Default one. A channel the operator has named carries that `name`.',
      querystring: z.object({ connection: z.string().min(1).optional() }),
      response: { 200: z.array(streamSchema), 502: error, 503: error },
    },
  }, async (req, reply) => {
    const tams = await opts.connections.clientFor(req.query.connection);
    if (!tams) return reply.code(503).send({ error: req.query.connection ? 'That TAMS connection does not exist, or it is an OSC gateway and no OSC access token is set.' : 'Set TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to read a TAMS store.' });
    let streams;
    try {
      streams = await listStreams(tams);
    } catch (err) {
      return reply.code(502).send({ error: `The store could not be read: ${err instanceof Error ? err.message : String(err)}` });
    }
    // The names are an extra: the cameras are listed even when they cannot be read.
    let names: Awaited<ReturnType<typeof allChannelNames>>;
    try {
      names = await allChannelNames(opts.db);
    } catch (err) {
      req.log.warn(`could not read the track names: ${err instanceof Error ? err.message : String(err)}`);
      return streams;
    }
    return streams.map((s) => {
      const own = names.get(s.id);
      if (!own) return s;
      return { ...s, channels: s.channels.map((c) => (own[c.index] ? { ...c, name: own[c.index] } : c)) };
    });
  });

  r.put('/streams/:id/channels/:index', {
    schema: {
      tags: ['store'],
      description: `Names one audio channel of a camera (the stream id and the 0-based channel index). The name is trimmed, at most ${CHANNEL_NAME_MAX} characters; an empty one clears it. A name for a channel the camera no longer has is kept and not listed.`,
      params: z.object({ id: z.string().min(1).max(200), index: z.coerce.number().int().min(0).max(999) }),
      body: z.object({ name: z.string().trim().max(CHANNEL_NAME_MAX) }),
      response: { 204: z.null() },
    },
  }, async (req, reply) => {
    await setChannelName(opts.db, req.params.id, req.params.index, req.body.name);
    return reply.code(204).send(null);
  });
}
