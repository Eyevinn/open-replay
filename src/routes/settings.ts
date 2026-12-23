import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { isConflict, type Db } from '../db/index.js';
import { audioTransitionDefaults, playlistAudioTransition } from '../db/library-types.js';
import { changeSystemDefaults, readSystemDefaults } from '../lib/audio-transition.js';

const error = z.object({ error: z.string(), message: z.string().optional() });

/** Settings of the whole installation, kept in the database. */
export async function settingsRoutes(app: FastifyInstance, opts: { db: Db }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const path = '/settings/audio-transition';

  r.get(path, {
    schema: { tags: ['settings'], description: 'The audio transition defaults that a new playlist gets a copy of.', response: { 200: audioTransitionDefaults } },
  }, async () => readSystemDefaults(opts.db));

  r.patch(path, {
    schema: {
      tags: ['settings'],
      description: 'Changes the named audio transition defaults. Playlists that exist keep their own settings.',
      body: playlistAudioTransition,
      response: { 200: audioTransitionDefaults, 400: error, 409: error },
    },
  }, async (req, reply) => {
    try {
      return await changeSystemDefaults(opts.db, req.body);
    } catch (err) {
      if (isConflict(err)) return reply.code(409).send({ error: 'conflict, retry' });
      throw err;
    }
  });
}
