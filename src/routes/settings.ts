import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { isConflict, type Db } from '../db/index.js';
import { audioTransitionDefaults, playlistAudioTransition, playlistVideoTransition, videoTransitionDefaults } from '../db/library-types.js';
import { changeSystemDefaults, readSystemDefaults } from '../lib/audio-transition.js';
import { readAudioFeatures, readPlayerFeatures } from '../lib/replay-link.js';
import * as video from '../lib/video-transition.js';
import type { Services } from '../services.js';

const error = z.object({ error: z.string(), message: z.string().optional() });

/** Settings of the whole installation, kept in the database. */
export async function settingsRoutes(app: FastifyInstance, opts: { db: Db; services: Services }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const path = '/settings/audio-transition';

  r.get(path, {
    schema: { tags: ['settings'], description: 'The audio transition defaults that a new playlist gets a copy of.', response: { 200: audioTransitionDefaults } },
  }, async () => readSystemDefaults(opts.db));

  r.get(`${path}/support`, {
    schema: { tags: ['settings'], description: 'Whether Strom plays and exports audio transitions. False also when Strom is not set or cannot be reached.', response: { 200: z.object({ transitions: z.boolean() }) } },
  }, async () => {
    const { strom } = opts.services;
    const audio = strom ? await readAudioFeatures(strom, 5000).catch(() => null) : null;
    return { transitions: audio?.transitions ?? false };
  });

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

  const videoPath = '/settings/video-transition';

  r.get(videoPath, {
    schema: { tags: ['settings'], description: 'The video transition defaults that a new playlist gets a copy of.', response: { 200: videoTransitionDefaults } },
  }, async () => video.readSystemDefaults(opts.db));

  r.get(`${videoPath}/support`, {
    schema: { tags: ['settings'], description: 'Whether Strom plays and exports video transitions. False also when Strom is not set or cannot be reached.', response: { 200: z.object({ transitions: z.boolean() }) } },
  }, async () => {
    const { strom } = opts.services;
    const features = strom ? await readPlayerFeatures(strom, 5000).catch(() => null) : null;
    return { transitions: features?.videoTransitions ?? false };
  });

  r.patch(videoPath, {
    schema: {
      tags: ['settings'],
      description: 'Changes the named video transition defaults. Playlists that exist keep their own settings.',
      body: playlistVideoTransition,
      response: { 200: videoTransitionDefaults, 400: error, 409: error },
    },
  }, async (req, reply) => {
    try {
      return await video.changeSystemDefaults(opts.db, req.body);
    } catch (err) {
      if (isConflict(err)) return reply.code(409).send({ error: 'conflict, retry' });
      throw err;
    }
  });
}
