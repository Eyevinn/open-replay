import nano from 'nano';
import type { DocumentScope, ServerScope } from 'nano';
import type { Config } from '../config.js';
import type { AudioTransition, VideoTransition } from './library-types.js';
import { migrateLibrary } from './migrate-library.js';
import type { ReplayDoc } from './types.js';

export interface Db {
  server: ServerScope;
  docs: DocumentScope<ReplayDoc>;
}

export function connectDb(config: Pick<Config, 'couchdbUrl' | 'couchdbName'>): Db {
  const server = nano(config.couchdbUrl);
  return { server, docs: server.db.use<ReplayDoc>(config.couchdbName) };
}

/** Creates the database and indexes if missing. Safe to run on every start. */
export async function initDb(db: Db, name: string): Promise<void> {
  try {
    await db.server.db.create(name);
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode !== 412) throw err; // 412 = exists
  }
  await db.docs.createIndex({
    index: { fields: ['type', 'createdAt'] },
    name: 'type-createdAt',
    ddoc: 'indexes',
  });
  await migrateLibrary(db.docs);
}

export async function pingDb(db: Db): Promise<boolean> {
  try {
    await db.server.db.get(db.docs.config.db);
    return true;
  } catch {
    return false;
  }
}

export function isNotFound(err: unknown): boolean {
  return (err as { statusCode?: number }).statusCode === 404;
}
export function isConflict(err: unknown): boolean {
  return (err as { statusCode?: number }).statusCode === 409;
}

/**
 * One closed-or-open hour of GPU time for one resource (osc-gpu-usage/v1). Its own document, not part of a replay set,
 * so it outlives a deleted set. The accrual (#71) writes it; the usage routes read it.
 */
export interface GpuHourDoc {
  /** `gpu-hour:<hour>:<resource>`: one per (hour, resource). */
  _id: string;
  _rev?: string;
  type: 'gpu-hour';
  /** ISO 8601 UTC, the top of the hour. */
  hour: string;
  resource: string;
  gpuPool: string;
  gpuClass: string;
  /** Integer, 0 to 3600. */
  seconds: number;
}

/** The installation's audio transition defaults (#308). One document, absent until they are first changed. */
export const AUDIO_TRANSITION_DEFAULTS_ID = 'settings:audio-transition';

export interface AudioTransitionDefaultsDoc {
  _id: typeof AUDIO_TRANSITION_DEFAULTS_ID;
  _rev?: string;
  type: 'settings';
  audioTransition: Partial<AudioTransition>;
}

/** The installation's video transition defaults (#330). One document, absent until they are first changed. */
export const VIDEO_TRANSITION_DEFAULTS_ID = 'settings:video-transition';

export interface VideoTransitionDefaultsDoc {
  _id: typeof VIDEO_TRANSITION_DEFAULTS_ID;
  _rev?: string;
  type: 'settings';
  videoTransition: Partial<VideoTransition>;
}

export function gpuHourId(hour: string, resource: string): string {
  return `gpu-hour:${hour}:${resource}`;
}
