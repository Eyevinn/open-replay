import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { GPU_SERVICE } from '../lib/gpu-usage.js';
import { exchangeServiceToken } from '../lib/osc-token.js';

/** The platform's gate reads the service token from this cookie: `<service id>.<environment>.sat`. The environment is fixed to `prod` (ADR-0010). */
export const SAT_COOKIE = `${GPU_SERVICE}.prod.sat`;
const MAX_AGE_S = 2 * 60 * 60;

/**
 * GET /reauth: renews the platform's service token for this app and sets it as the app's cookie, so a Studio tab that stays open keeps its sign-in.
 * Modelled on Open Intercom's `/api/v1/reauth`. Registered inside the `/api/v1` block, so the `API_KEY` check covers it. The token goes only into the
 * HttpOnly cookie: never into the body or a log. Without `OSC_ACCESS_TOKEN` there is nothing to renew: `{ renewed: false }`.
 */
export async function reauthRoutes(app: FastifyInstance, opts: { oscAccessToken?: string; retryDelayMs?: number }) {
  app.get('/reauth', {
    schema: { description: 'Renew the platform service token and set it as the service cookie.', response: { 200: z.object({ renewed: z.boolean() }), 502: z.object({ error: z.string() }) } },
  }, async (req, reply) => {
    if (!opts.oscAccessToken) return { renewed: false };
    try {
      const { token } = await exchangeServiceToken(opts.oscAccessToken, GPU_SERVICE, opts.retryDelayMs);
      reply.header('set-cookie', `${SAT_COOKIE}=Bearer ${token}; Path=/; Max-Age=${MAX_AGE_S}; HttpOnly; Secure; SameSite=Strict`);
      return { renewed: true };
    } catch {
      // The error itself can carry the token service's address; log only that it failed.
      req.log.warn('reauth: the token service did not give a new token');
      return reply.code(502).send({ error: 'The platform did not give a new token. Try again later.' });
    }
  });
}
