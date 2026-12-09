import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { baseGroupOf, METER_BLOCK, prvGroupOf } from '../lib/replay-flow.js';
import { meterFeed } from '../lib/strom-events.js';
import type { Services } from '../services.js';
import { flowOf, listFlows, type StromFlow } from './playback.js';

/** The flow's program meter is there only when the flow was built with one (older replays have none). */
const hasMeter = (flow: StromFlow | undefined): flow is StromFlow => !!flow?.blocks?.some((b) => b.id === METER_BLOCK && b.block_definition_id === 'builtin.meter');

/**
 * The level meters of a replay's program, for the Studio: PGM's and PRV's `meter_pgm` (ADR-0015) as server-sent events. The
 * API reads Strom's event stream with its own key and forwards only the meters of the two flows of this replay.
 */
export async function meterRoutes(app: FastifyInstance, opts: { services: Services }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { strom, stromEvents } = opts.services;
  const error = z.object({ error: z.string() });

  r.get('/groups/:groupId/meters', {
    schema: {
      tags: ['playback'],
      description: 'Server-sent events with the program level meters of a replay: `data: {"pgm":{"peak":[L,R],"rms":[L,R]},"prv":{...}}` in dB, about 15 a second. A screen shows once its flow has reported. 404 when the replay has no flow with a meter (start it again).',
      params: z.object({ groupId: z.string().min(1) }),
      response: { 404: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom || !stromEvents) return reply.code(503).send({ error: 'Set STROM_URL to read the meters.' });
    const base = baseGroupOf(req.params.groupId);
    let flows: Partial<Record<'pgm' | 'prv', string>>;
    try {
      const all = await listFlows(strom);
      const pgm = flowOf(all, base);
      const prv = flowOf(all, prvGroupOf(base));
      flows = { ...(hasMeter(pgm) ? { pgm: pgm.id } : {}), ...(hasMeter(prv) ? { prv: prv.id } : {}) };
    } catch (err) {
      return reply.code(502).send({ error: `Strom could not be reached: ${err instanceof Error ? err.message : String(err)}` });
    }
    if (!flows.pgm && !flows.prv) return reply.code(404).send({ error: 'This replay has no level meters.' });

    // The reply is ours from here: server-sent events keep it open. Headers set so far (CORS, helmet) are kept.
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { ...reply.getHeaders(), 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' } as Record<string, string>);
    res.write(': meters\n\n');
    const stop = meterFeed(stromEvents, flows, (frame) => res.write(`data: ${JSON.stringify(frame)}\n\n`));
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    const done = () => {
      clearInterval(heartbeat);
      stop();
    };
    req.raw.on('close', done);
    res.on('close', done);
  });
}
