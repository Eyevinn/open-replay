import type { DocumentScope } from 'nano';
import { AUDIO_TRANSITION_DEFAULTS_ID, isNotFound, type AudioTransitionDefaultsDoc, type Db } from '../db/index.js';
import type { AudioTransition } from '../db/library-types.js';

/** The system defaults until someone changes them. */
export const BUILT_IN_DEFAULTS: AudioTransition = {
  type: 'mix', durationMs: 200, alignment: 'centred', offsetMs: 0, curve: 'equalPower', fadeInMs: 0, fadeOutMs: 0,
};

type EntrySettings = Partial<Omit<AudioTransition, 'fadeInMs' | 'fadeOutMs'>>;

/**
 * What a playlist with no settings of its own reads as: a cut with no fades. The other values are used when an entry or the playlist sets a type
 * other than a cut and nothing else. They are fixed, so a change of the system defaults never changes an existing playlist.
 */
const unset: AudioTransition = { ...BUILT_IN_DEFAULTS, type: 'cut' };

/** The playlist's settings as they apply, fades included. */
export function playlistTransition(playlist: Partial<AudioTransition> | undefined): AudioTransition {
  return { ...unset, ...playlist };
}

/** How the sound goes into an entry: each setting is the entry's own, else the playlist's, else that of a playlist with none. */
export function entryTransition(playlist: Partial<AudioTransition> | undefined, entry: EntrySettings | undefined): Required<EntrySettings> {
  const { fadeInMs: _in, fadeOutMs: _out, ...base } = playlistTransition(playlist);
  return { ...base, ...entry };
}

/** A cut at the clip boundary is what Strom does with no `transition` at all, so none is sent for it. */
export const isPlainCut = (t: Required<EntrySettings>): boolean => t.type === 'cut' && t.offsetMs === 0;

/** A stored playlist's fade-in and fade-out (0 is off). */
export function playlistFades(playlist: Record<string, unknown>): { fadeInMs: number; fadeOutMs: number } {
  const { fadeInMs, fadeOutMs } = playlistTransition(playlist['audioTransition'] as Partial<AudioTransition> | undefined);
  return { fadeInMs, fadeOutMs };
}

const docsOf = (db: Db) => db.docs as unknown as DocumentScope<AudioTransitionDefaultsDoc>;

async function defaultsDoc(db: Db): Promise<AudioTransitionDefaultsDoc | undefined> {
  try {
    return await docsOf(db).get(AUDIO_TRANSITION_DEFAULTS_ID);
  } catch (err) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
}

export async function readSystemDefaults(db: Db): Promise<AudioTransition> {
  return { ...BUILT_IN_DEFAULTS, ...(await defaultsDoc(db))?.audioTransition };
}

/** Changes the settings that are named and answers all of them. Throws the database's conflict when another change got there first. */
export async function changeSystemDefaults(db: Db, patch: Partial<AudioTransition>): Promise<AudioTransition> {
  const cur = await defaultsDoc(db);
  const audioTransition = { ...BUILT_IN_DEFAULTS, ...cur?.audioTransition, ...patch };
  await docsOf(db).insert({ ...cur, _id: AUDIO_TRANSITION_DEFAULTS_ID, type: 'settings', audioTransition });
  return audioTransition;
}
