import type { FastifyBaseLogger } from 'fastify';
import type { Outcome } from './outcome.js';

/** Cue a clip by id on a screen's group: what `PUT /groups/:groupId/playback/clip` does (`playlist-play.ts`). The body is checked by the function. */
export type CueClip = (screenId: string, body: unknown, log: Pick<FastifyBaseLogger, 'warn'>) => Promise<Outcome<unknown, 400 | 404 | 409 | 502 | 503>>;

const cuers = new WeakMap<object, CueClip>();
/** The clip route registers its function once per `Services`, so the live socket calls the same code (ADR-0025). */
export const setClipCue = (services: object, fn: CueClip): void => void cuers.set(services, fn);
export const clipCueOf = (services: object): CueClip | undefined => cuers.get(services);
