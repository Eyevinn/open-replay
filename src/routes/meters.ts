import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { meterOf, trackMeterOf, type Screen } from '../lib/replay-flow.js';
import { METER_FEED_MS, meterFeed } from '../lib/strom-events.js';
import type { Services } from '../services.js';
import { flowOf, listFlows, type StromFlow } from './playback.js';

/** A screen's meter is there only when the flow was built with one (older replays have none). */
const hasMeter = (flow: StromFlow, screen: Screen) => !!flow.blocks?.some((b) => b.id === meterOf(screen) && b.block_definition_id === 'builtin.meter');

/** How many track meters a screen has (#271): none in a flow without track mode. */
const trackMeters = (flow: StromFlow, screen: Screen) => {
  let n = 0;
  while (flow.blocks?.some((b) => b.id === trackMeterOf(screen, n) && b.block_definition_id === 'builtin.meter')) n++;
  return n;
};

/**
 * The level meters of a replay, for the Studio: the program bus's `meter_pgm` as PGM and the preview bus's `meter_prv` as PRV (ADR-0018,
 * ADR-0019) as server-sent events. They follow the buses, which a Take does not change. The API reads Strom's event stream with its own key and forwards only the meters of this replay's flow.
 */
export async function meterRoutes(app: FastifyInstance, opts: { services: Services }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { strom, stromEvents } = opts.services;
  const error = z.object({ error: z.string() });

  r.get('/groups/:groupId/meters', {
    schema: {
      tags: ['playback'],
      description: 'Server-sent events with the program level meters of a replay: `data: {"pgm":{"peak":[L,R],"rms":[L,R]},"prv":{...}}` in dB, about 15 a second. A flow in track mode also sends `"tracks":{"pgm":[level|null, ...],"prv":[...]}`, one per audio track in order. A screen shows once its flow has reported. 404 when the replay has no flow with a meter (start it again).',
      params: z.object({ groupId: z.string().min(1) }),
      response: { 404: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom || !stromEvents) return reply.code(503).send({ error: 'Set STROM_URL to read the meters.' });
    let flowId = '';
    let screens: Screen[] = [];
    const tracks: Partial<Record<Screen, number>> = {};
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      flowId = flow?.id ?? '';
      screens = flow ? (['pgm', 'prv'] as const).filter((sc) => hasMeter(flow, sc)) : [];
      if (flow) for (const sc of screens) tracks[sc] = trackMeters(flow, sc);
    } catch (err) {
      return reply.code(502).send({ error: `Strom could not be reached: ${err instanceof Error ? err.message : String(err)}` });
    }
    if (screens.length === 0) return reply.code(404).send({ error: 'This replay has no level meters.' });

    // The reply is ours from here: server-sent events keep it open. Headers set so far (CORS, helmet) are kept.
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { ...reply.getHeaders(), 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' } as Record<string, string>);
    res.write(': meters\n\n');
    const stop = meterFeed(stromEvents, flowId, screens, (frame) => res.write(`data: ${JSON.stringify(frame)}\n\n`), METER_FEED_MS, tracks);
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    const done = () => {
      clearInterval(heartbeat);
      stop();
    };
    req.raw.on('close', done);
    res.on('close', done);
  });
}
