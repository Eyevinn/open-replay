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
 *   camera, may have its own speed, and has four audio-track switches (stored only: the replay flow has no audio yet).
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
});

/** The four audio-track switches of an entry, in track order. New entries have Tracks 1 and 2 on. */
export const audioTracks = z.tuple([z.boolean(), z.boolean(), z.boolean(), z.boolean()]);
export const defaultAudioTracks: [boolean, boolean, boolean, boolean] = [true, true, false, false];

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
  audioTracks: audioTracks.default(defaultAudioTracks),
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
export const clipSchema = clipInput.omit({ id: true }).extend({ number: z.number().int().positive(), ...stored });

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
