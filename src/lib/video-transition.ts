import type { DocumentScope } from 'nano';
import { VIDEO_TRANSITION_DEFAULTS_ID, isNotFound, type Db, type VideoTransitionDefaultsDoc } from '../db/index.js';
import type { VideoTransition } from '../db/library-types.js';

/**
 * The system defaults until someone changes them. A cut is also what a playlist with no settings of its own reads as, so these serve for that too;
 * they are fixed, so a change of the system defaults never changes an existing playlist.
 */
export const BUILT_IN_DEFAULTS: VideoTransition = {
  type: 'cut', durationMs: 400, alignment: 'centred', curve: 'linear', fadeColour: '#000000', wipeDirection: 'leftToRight', fadeInMs: 0, fadeOutMs: 0,
};

type EntrySettings = Partial<Omit<VideoTransition, 'fadeInMs' | 'fadeOutMs'>>;

/** The playlist's settings as they apply, fades included. */
export function playlistTransition(playlist: Partial<VideoTransition> | undefined): VideoTransition {
  return { ...BUILT_IN_DEFAULTS, ...playlist };
}

/**
 * How the picture goes into an entry: each setting is the entry's own, else the playlist's, else that of a playlist with none. A cut lasts 0 ms,
 * whatever duration is stored or inherited.
 */
export function entryTransition(playlist: Partial<VideoTransition> | undefined, entry: EntrySettings | undefined): Required<EntrySettings> {
  const { fadeInMs: _in, fadeOutMs: _out, ...base } = playlistTransition(playlist);
  const t = { ...base, ...entry };
  return t.type === 'cut' ? { ...t, durationMs: 0 } : t;
}

/** A stored playlist's video fade-in and fade-out, each in the playlist's fade colour (a duration of 0 is off). */
export function playlistFades(playlist: Record<string, unknown>): { videoFadeIn: { durationMs: number; color: string }; videoFadeOut: { durationMs: number; color: string } } {
  const { fadeInMs, fadeOutMs, fadeColour } = playlistTransition(playlist['videoTransition'] as Partial<VideoTransition> | undefined);
  return { videoFadeIn: { durationMs: fadeInMs, color: fadeColour }, videoFadeOut: { durationMs: fadeOutMs, color: fadeColour } };
}

const docsOf = (db: Db) => db.docs as unknown as DocumentScope<VideoTransitionDefaultsDoc>;

async function defaultsDoc(db: Db): Promise<VideoTransitionDefaultsDoc | undefined> {
  try {
    return await docsOf(db).get(VIDEO_TRANSITION_DEFAULTS_ID);
  } catch (err) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
}

export async function readSystemDefaults(db: Db): Promise<VideoTransition> {
  return { ...BUILT_IN_DEFAULTS, ...(await defaultsDoc(db))?.videoTransition };
}

/** Changes the settings that are named and answers all of them. Throws the database's conflict when another change got there first. */
export async function changeSystemDefaults(db: Db, patch: Partial<VideoTransition>): Promise<VideoTransition> {
  const cur = await defaultsDoc(db);
  const videoTransition = { ...BUILT_IN_DEFAULTS, ...cur?.videoTransition, ...patch };
  await docsOf(db).insert({ ...cur, _id: VIDEO_TRANSITION_DEFAULTS_ID, type: 'settings', videoTransition });
  return videoTransition;
}
