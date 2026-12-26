import { z } from 'zod';
import { taiNs } from './types.js';

/**
 * The library: what an operator keeps between replays. Marks, clips and playlists.
 *
 * - A mark is a moment on a group's timeline. `t` is on the group's axis (the same axis as
 *   Strom's replay API), in nanoseconds as a decimal string.
 * - A clip belongs to a group and has a server-given `number`, a list of `tags` and a saved `speed` (1, 0.5 or 0.25).
 *   A playlist entry follows its clip's speed unless it has its own.
 * - A clip is a range on the group's axis (`inT`/`outT`, the same axis as Strom's replay API) with a
 *   default camera, `streamId`. Strom keeps one sync offset per camera and applies it to every player
 *   that shows it, so a clip needs no offset of its own and stays in sync if the offsets are trimmed.
 *   Another camera can be cued at the same range.
 * - A playlist belongs to a group and is an ordered list of entries. An entry has a server-given `entryId` (stable,
 *   kept when a save sends it), an `enabled` flag (a run skips a disabled entry), names a clip, may name another
 *   camera, may have its own speed, and has audio on or off (ADR-0018; it replaced the four audio-track switches).
 *
 * Nothing here copies media. All three point into the recording.
 */

const name = z.string().min(1).max(200);
const groupId = z.string().min(1).max(100);
const tagName = z.string().trim().min(1).max(50);
/** A clip's tags: a list of words, each once. */
const tagList = z.array(tagName).max(50).transform((l) => [...new Set(l)]);
/** Wall-clock time of the moment (milliseconds since the epoch, UTC), kept for showing it to a person. The exact time is `t` or `inT`. */
const utcMs = z.number().finite().nonnegative().optional();
/** A caller may choose the id (`<kind>:<letters, digits, dashes>`) so it can show the item before the server answers. A taken id is a conflict. */
const idFor = (kind: string) => z.string().regex(new RegExp(`^${kind}:[A-Za-z0-9-]{1,80}$`), `${kind}:<letters, digits, dashes>`).optional();

/** A mark's optional name: trimmed, at most 80 characters. An empty string means no name (the server stores no key). */
export const markNameMax = 80;
const markName = z.string().trim().max(markNameMax).optional().describe(`Optional name of the mark, at most ${markNameMax} characters. An empty string clears it.`);

export const markInput = z.object({
  id: idFor('mark'),
  groupId,
  t: taiNs,
  utcMs,
  name: markName,
});

/** The speeds a clip or an entry can save: 100, 50 or 25 %. Any other value is refused. */
export const savedSpeeds = [1, 0.5, 0.25] as const;
export const savedSpeed = z.union([z.literal(1), z.literal(0.5), z.literal(0.25)]);

/** A list of channel indices: non-negative integers, no repeats, at most 8 (the player's cap). */
export const audioChannels = z
  .array(z.number().int().nonnegative())
  .max(8)
  .refine((l) => new Set(l).size === l.length, 'audioChannels: an index is listed twice');

/**
 * The thumbnail markers a clip carries (ADR-0024), by camera (TAMS stream id): the In the image was made for, and whether there is an `image`
 * (an attachment named `thumb-<streamId>`) or `nofootage` (Strom said the footage is not there; not asked again until the In changes).
 * Written by the server only: a client's input and patch never carry it.
 */
export const thumbMarker = z.object({ inT: taiNs, state: z.enum(['image', 'nofootage']) });
export const thumbMarkers = z.record(z.string(), thumbMarker);
export type ThumbMarkers = z.infer<typeof thumbMarkers>;
/** The name of the attachment that holds a camera's image on a clip's document. */
export const thumbName = (streamId: string) => `thumb-${streamId}`;

export const clipInput = z.object({
  id: idFor('clip'),
  groupId,
  name,
  /** The default camera: the stream (Open Replay source) the clip plays from. */
  streamId: z.string().min(1).max(100),
  /** The camera's key in its replay set (ADR-0006), so another angle of the range can be found in the set. Old clips have none. */
  cameraKey: z.string().min(1).max(100).optional(),
  /** The range on the group's axis, nanoseconds as decimal strings. */
  inT: taiNs,
  outT: taiNs,
  /** Wall-clock time of the in point, for display. */
  utcMs,
  tags: tagList.default([]),
  notes: z.string().max(2000).optional(),
  /** The speed the clip is saved at. A playlist entry follows it unless the entry has its own. */
  speed: savedSpeed.default(1),
  /** Audio on or off when the clip is played on its own, outside a playlist (ADR-0018). Clips saved before it have it on. */
  audio: z.boolean().default(true),
  /**
   * The camera's audio channels the clip plays on its own (ADR-0022): same rules as an entry's list. A clip that has none (saved before, or never set)
   * reads `audio`: false is silent, else all channels. A playlist entry starts from a copy of it and keeps its own list after.
   */
  audioChannels: audioChannels.optional(),
});

/**
 * Audio transitions between playlist entries (#308). Playback and export send them to a Strom that has them (#311).
 * Times are whole milliseconds of playback time. The names are Open Replay's own.
 */
const transitionMs = z.number().int().min(0).max(2000);
const transitionShape = {
  /** `cut`, `mix` (crossfade), `fadeIn` (incoming fades in), `fadeOut` (outgoing fades out) or `vFade` (out, then in). */
  type: z.enum(['cut', 'mix', 'fadeIn', 'fadeOut', 'vFade']),
  /** Not used for a cut. */
  durationMs: transitionMs,
  /** Where the transition sits against the clip boundary: centred on it, starting at it or ending at it. */
  alignment: z.enum(['centred', 'start', 'end']),
  /** Negative is earlier, positive is later. */
  offsetMs: z.number().int().min(-2000).max(2000),
  curve: z.enum(['equalPower', 'linear']),
};
/** The settings of the whole installation and of a playlist: the transition, and the playlist's fade in and fade out (0 is off). */
const playlistTransitionShape = { ...transitionShape, fadeInMs: transitionMs, fadeOutMs: transitionMs };

export const audioTransitionDefaults = z.object(playlistTransitionShape);
/** A change of some of the settings. An unknown key is refused, so a misspelt setting is not silently lost. */
export const playlistAudioTransition = z.object(playlistTransitionShape).partial().strict();
/** An entry's own settings, each on its own: it says how the sound goes from the entry before into this one. No playlist fades here. */
export const entryAudioTransition = z.object(transitionShape).partial().strict();

export type AudioTransition = z.infer<typeof audioTransitionDefaults>;

/**
 * Video transitions between playlist entries (#330), with the same three levels as the audio ones and settings of their own. Playback and export
 * send them to a Strom that has them (#332). Times are whole milliseconds of playback time.
 */
const videoTransitionShape = {
  /** `cut`, `mix` (dissolve), `wipe`, `fadeIn` (incoming fades in from the colour), `fadeOut` (outgoing fades to it) or `vFade` (out, then in; half each). */
  type: z.enum(['cut', 'mix', 'wipe', 'fadeIn', 'fadeOut', 'vFade']),
  /** Not used for a cut. */
  durationMs: transitionMs,
  /** Where the transition sits against the clip boundary: centred on it, starting at it or ending at it. */
  alignment: z.enum(['centred', 'start', 'end']),
  /** Linear is the only curve for now. */
  curve: z.enum(['linear']),
  /** The solid colour of the fades, `#rrggbb`. */
  fadeColour: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'fadeColour: a colour as #rrggbb'),
  /** Which way a wipe moves. */
  wipeDirection: z.enum(['leftToRight', 'rightToLeft']),
};
/** The settings of the whole installation and of a playlist: the transition, and the playlist's fade in and fade out (0 is off). */
const playlistVideoTransitionShape = { ...videoTransitionShape, fadeInMs: transitionMs, fadeOutMs: transitionMs };

export const videoTransitionDefaults = z.object(playlistVideoTransitionShape);
/** A change of some of the settings. An unknown key is refused. */
export const playlistVideoTransition = z.object(playlistVideoTransitionShape).partial().strict();
/** An entry's own settings, each on its own: how the picture goes from the entry before into this one. No playlist fades here. */
export const entryVideoTransition = z.object(videoTransitionShape).partial().strict();

export type VideoTransition = z.infer<typeof videoTransitionDefaults>;

export const playlistItem = z.object({
  /** Given by the server, unique within the playlist, never changed. A save that sends none gets a new one; one that sends it keeps it. */
  entryId: z.string().regex(/^[A-Za-z0-9-]{1,80}$/, 'entryId: letters, digits, dashes').optional(),
  /** A run never cues an entry that is not enabled. */
  enabled: z.boolean().default(true),
  clipId: z.string().min(1),
  /** The camera to play the clip from. The clip's own camera when left out. */
  streamId: z.string().min(1).max(100).optional(),
  /** The entry's own speed. Left out, the entry follows its clip's speed. */
  speed: savedSpeed.optional(),
  /**
   * The camera's audio channels this entry plays (ADR-0022): 0-based indices, at most 8, none twice. An empty list is silent. The server fills it
   * in on save; an entry that has none (saved before, or the lookup failed) reads `audio` instead: false is silent, else all channels.
   */
  audioChannels: audioChannels.optional(),
  /** Old entries only (ADR-0018): on or off. No longer written, and with no default, so an old `false` can still be told from no value. */
  audio: z.boolean().optional(),
  /** The entry's overrides (#308). A setting left out follows the playlist; a save without it removes it. */
  audioTransition: entryAudioTransition.optional(),
  /** The entry's video overrides (#330), with the same rules. */
  videoTransition: entryVideoTransition.optional(),
});

export const playlistInput = z.object({
  id: idFor('playlist'),
  name,
  groupId,
  /** Start playing when the playlist is loaded. Stored: the Studio acts on it. */
  autoPlay: z.boolean().default(false),
  items: z.array(playlistItem).max(500).default([]),
  /** What happens after the last item: hold the last frame, play the list again, or go live. */
  endAction: z.enum(['freeze', 'loop', 'live']).default('freeze'),
  /**
   * The playlist's audio transition settings (#308). A new playlist gets a copy of the system defaults, with what it sends on top; a patch changes
   * only the settings it names. No zod default: a playlist saved before has none and reads as a cut with no fades.
   */
  audioTransition: playlistAudioTransition.optional(),
  /** The playlist's video transition settings (#330), with the same rules. A playlist saved before reads as a cut with no fades. */
  videoTransition: playlistVideoTransition.optional(),
});

/** A patch may carry the `rev` it was read at; a mismatch is a conflict instead of a silent overwrite. */
const withRev = { rev: z.string().optional() };
export const markPatch = markInput.omit({ id: true }).partial().extend(withRev);
/** A clip's number is per group, so its group can't change. */
export const clipPatch = clipInput.omit({ id: true, groupId: true }).partial().extend(withRev);
/** A playlist's group can't change. */
export const playlistPatch = playlistInput.omit({ id: true, groupId: true }).partial().extend(withRev);

const stored = { id: z.string(), rev: z.string(), createdAt: z.string(), updatedAt: z.string() };
export const markSchema = markInput.omit({ id: true }).extend(stored);
/** `number` is given by the server: a running number per group, never reused. */
export const clipSchema = clipInput.omit({ id: true }).extend({
  number: z.number().int().positive(),
  thumbs: thumbMarkers.optional(),
  /** Set by the API only (never read from a request): the clip covers a file imported into the group's store, not a camera recording. Absent on a camera clip. */
  imported: z.literal(true).optional(),
  ...stored,
});

export const tagNameSchema = tagName;
export const tagSchema = z.object({ name: tagName, count: z.number().int().nonnegative() });
export const playlistSchema = playlistInput.omit({ id: true, items: true }).extend({ items: z.array(playlistItem.extend({ entryId: z.string() })).max(500), ...stored });

export type Mark = z.infer<typeof markSchema>;
export type Clip = z.infer<typeof clipSchema>;
export const playlistCopyInput = z.object({ name });

export type Playlist = z.infer<typeof playlistSchema>;

export type LibraryKind = 'mark' | 'clip' | 'playlist';

/** Bookkeeping documents of a group: the clip counter and the stored tag list. */
export const counterId = (groupId: string) => `counter:clip:${groupId}`;
export const tagListId = (groupId: string) => `taglist:${groupId}`;

/** The stored CouchDB document: the API shape without `id`/`rev`, plus CouchDB's own fields. */
export type LibraryDoc<T> = Omit<T, 'id' | 'rev'> & {
  _id: string;
  _rev?: string;
  type: LibraryKind;
};
