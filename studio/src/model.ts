// The objects of Open Replay, as ADR-0001 in the dev team repo defines them. A stream is read from a TAMS store;
// everything else is Open Replay's own data.

import type { ShortcutPrefs } from './replayPage/shortcuts'

export type StreamId = string

/** One audio channel of a camera (ADR-0022): its 0-based index and its label (empty when it has none). */
export interface AudioChannel {
  index: number
  label: string
}

/** A recorded stream found in the store (a TAMS flow with its source's label). Never stored by Open Replay. */
export interface Stream {
  id: StreamId
  label: string
  tags: Record<string, string>
  /** For example "1080p50". */
  format: string
  hasAudio: boolean
  /** The camera's audio channels (ADR-0022). Absent from an API that does not send them: read it as none. */
  channels?: AudioChannel[]
  /** When the first segment starts, epoch ms. */
  startedAt: number
  /** When the last segment ends, epoch ms. `null` while the stream is still being written. */
  endedAt: number | null
  /** How far the newest segment is behind the clock while live, in ms. */
  lagMs: number
}

/** How a replay finds its cameras (ADR-0006): the backend resolves it in the TAMS store each time a replay starts. */
export type Selector =
  /** Every stream carrying all of one to four tags, each `key=value` (ADR-0008). The backend reads an older one-tag set as a list of one. */
  | { kind: 'tags'; tags: string[] }
  /** TAMS flows named one by one. */
  | { kind: 'endpoints'; flowIds: string[] }

/** What the operator edited about one camera of a set, kept under the camera's key. */
export interface CameraEdit {
  label?: string
  /** Trim added to this camera's timestamps. Stored; not yet sent to Strom. */
  offsetMs?: number
}

/**
 * A replay set: a name and a selector, kept by the backend. Its id is the replay's group id, which marks, clips and
 * playlists use. The cameras are not part of it: they are found in the store each time.
 */
export interface ReplaySet {
  id: string
  name: string
  /** The TAMS gateway the set reads: one per set. */
  gateway: string
  selector: Selector
  /** Edits by camera key (`video_in_N` for a production, else the flow id). */
  cameras: Record<string, CameraEdit>
  /** Listed under Replays. `false` for a replay made only to be run now. Absent counts as saved. */
  saved?: boolean
  /** The TAMS connection the replay reads (ADR-0009); absent: the Default one. */
  connectionId?: string
  /** Where the replay's program goes (an SRT address); absent: nowhere. Used when the replay is started from the Replays page. */
  outputUri?: string
  /** The graphic (its id) on each layer of program; absent: none. Fixed while the replay runs. */
  dsk1?: string
  dsk2?: string
  createdAt: string
}

/** What a screen needs to name a replay: its id (the replay's group id) and name. */
export type GroupRef = Pick<ReplaySet, 'id' | 'name'>

/** A graphic of the installation's one list: a name and the address its layer renders. */
export interface Graphic {
  id: string
  name: string
  address: string
}

/** A graphic layer of program: DSK 1 or DSK 2 (2 lies on top). */
export type DskLayer = 1 | 2

/** A moment on the timeline. */
export interface Mark {
  /** The exact time on the group's axis, nanoseconds as a decimal string. */
  t: string
  id: string
  groupId: string
  /** Wall-clock time in epoch ms, for showing. The page numbers marks in time order. */
  at: number
  /** Optional, at most 80 characters (ADR-0004). Absent shows as `Mark <n>`. */
  name?: string
}

/** A range on one stream with tags and no speed (a single clip plays at the fader's). It points into the recording and is never a copy. */
export interface Clip {
  /** Exact in and out on the group's axis, nanoseconds as decimal strings. */
  inT: string
  outT: string
  id: string
  groupId: string
  /** A running number per group, given by the server and never reused. 0 until the server has answered a new clip. */
  number: number
  name: string
  streamId: StreamId
  /** The camera's key in its replay set, so another angle of the range can be found. Old clips have none. */
  cameraKey?: string
  at: number
  durationMs: number
  tags: string[]
  /** The speed the clip is saved at (1, 0.5 or 0.25, ADR-0015). Absent only in old fixtures: read it as `speed ?? 1`. */
  speed?: number
  /** The clip was made by importing a file (#238): its stream is not a camera. Set by the API only. */
  imported?: boolean
  /** When the server stored the clip (ISO 8601); a clip not yet answered has the browser's time. Orders clips with the same In (#57). Absent only in old fixtures. */
  createdAt?: string
  /** Audio on or off when the clip is played on its own, outside a playlist (ADR-0018). Absent (old fixtures) means on. */
  audio?: boolean
  /** The camera's channels the clip plays on its own (ADR-0022), 0-based; an empty list is silent. Absent on a clip saved before it: then `audio` false reads as none, anything else as all. A playlist entry starts from a copy of it. */
  audioChannels?: number[]
  /**
   * The thumbnail markers the server holds, by camera (ADR-0024): the In an image was made for, and `image` or `nofootage` (the footage is not
   * there: the Studio does not ask for it). Absent when the server has made none yet; the row then tries and keeps the placeholder on a 404.
   */
  thumbs?: Record<string, { inT: string; state: 'image' | 'nofootage' }>
}

/** Audio transition settings (#308), in whole milliseconds. Each is optional: what is left out is not set at this level. */
export interface AudioTransition {
  type?: 'cut' | 'mix' | 'fadeIn' | 'fadeOut' | 'vFade'
  durationMs?: number
  alignment?: 'centred' | 'start' | 'end'
  offsetMs?: number
  curve?: 'equalPower' | 'linear'
}

/** A playlist's settings also have its fade in and fade out (0 is off). */
export interface PlaylistAudioTransition extends AudioTransition {
  fadeInMs?: number
  fadeOutMs?: number
}

/** Video transition settings (#330), stored by the API, in whole milliseconds. Each is optional: what is left out is not set at this level. */
export interface VideoTransition {
  type?: 'cut' | 'mix' | 'wipe' | 'fadeIn' | 'fadeOut' | 'vFade'
  durationMs?: number
  alignment?: 'centred' | 'start' | 'end'
  curve?: 'linear'
  /** `#rrggbb`. */
  fadeColour?: string
  wipeDirection?: 'leftToRight' | 'rightToLeft'
}

/** A playlist's video settings also have its fade in and fade out (0 is off). */
export interface PlaylistVideoTransition extends VideoTransition {
  fadeInMs?: number
  fadeOutMs?: number
}

export interface PlaylistItem {
  /** The entry's id, given by the server and kept by every save (ADR-0016). A new entry has none until the server has answered; a save that sends none gets one. */
  entryId?: string
  /** A run skips an entry that is not enabled. Absent means enabled. */
  enabled?: boolean
  clipId: string
  /** The camera to play the clip from; the clip's own when left out. */
  streamId?: string
  /** The entry's own speed (1, 0.5 or 0.25). Absent: the entry follows its clip's speed (ADR-0015); read it as `speed ?? 1` where a number is needed. */
  speed?: number
  /**
   * The camera's channels this entry plays (ADR-0022), 0-based. An empty list is silent. Absent on an entry just added (the server fills it in on
   * save) and on an old one: then `audio` false reads as none, anything else as all.
   */
  audioChannels?: number[]
  /** Old entries only (ADR-0018): the Studio no longer writes it, and sends back what it read so the server can convert it. */
  audio?: boolean
  /** The entry's overrides of the playlist's audio transition; a save must send them back, or they are removed. */
  audioTransition?: AudioTransition
  /** The entry's video overrides; a save must send them back, or they are removed. */
  videoTransition?: VideoTransition
}

export interface Playlist {
  id: string
  name: string
  /** The group the playlist belongs to (ADR-0004); the API requires it on create. */
  groupId: string
  items: PlaylistItem[]
  /** The Auto-play switch (#10). Stored on the server; no run reads it yet. */
  autoPlay?: boolean
  /** What happens after the last item: hold the last frame (the default), play the list again, or go live. */
  endAction?: EndAction
  /** The playlist's audio transition; absent on a playlist saved before it (a cut with no fades). */
  audioTransition?: PlaylistAudioTransition
  /** The playlist's video transition; absent on a playlist saved before it (a cut with no fades). */
  videoTransition?: PlaylistVideoTransition
}

export type EndAction = 'freeze' | 'loop' | 'live'

/** Where a replay's program can go: a named SRT destination, such as a replay slot of an Open Live production. */
export interface Output {
  id: string
  name: string
  /** An SRT address, for example srt://127.0.0.1:5031?mode=caller. */
  uri: string
}

export interface Settings {
  /** The tags offered on marks and clips. */
  markTags: string[]
  /** The Replay and Clip length buttons, in seconds, ascending (#189). Absent: 5, 10, 15 and 30. */
  replayLengths?: number[]
  /** Seconds after Out (#11), kept in whole frames at the group's frame rate. Absent until set: one second then. */
  framesAfter?: number
  /** How far behind the live edge a replay started from this browser plays, in ms. Absent: the backend's default. */
  liveMarginMs?: number
  /** The keyboard shortcuts the operator changed (#193). Absent: every action has its default key. */
  shortcuts?: ShortcutPrefs
}

/** What the studio keeps between visits. */
export interface UserData {
  marks: Mark[]
  clips: Clip[]
  playlists: Playlist[]
  outputs: Output[]
  settings: Settings
  /** The playlist open on the Playlist tab, per group, kept in this browser (#10). */
  openPlaylists?: Record<string, string>
}

export const SPEEDS = [0.25, 0.5, 1] as const
