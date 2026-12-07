import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Services } from '../services.js';

/** What the Studio needs to know about where the backend runs. */
export async function configRoutes(app: FastifyInstance, opts: { services: Services }) {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/config',
    {
      schema: {
        description: 'Settings of the backend the Studio shows or defaults to. `liveMarginMs` is how far behind the live edge a replay plays when the Studio sets none; null when Strom chooses it (REPLAY_LIVE_MARGIN_MS=auto).',
        response: { 200: z.object({ liveMarginMs: z.number().int().nullable() }) },
      },
    },
    async () => ({ liveMarginMs: opts.services.liveMarginMs ?? null }),
  );
}
