// The objects of Open Replay, as ADR-0001 in the dev team repo defines them. A stream is read from a TAMS store;
// everything else is Open Replay's own data.

export type StreamId = string

/** A recorded stream found in the store (a TAMS flow with its source's label). Never stored by Open Replay. */
export interface Stream {
  id: StreamId
  label: string
  tags: Record<string, string>
  /** For example "1080p50". */
  format: string
  hasAudio: boolean
  /** When the first segment starts, epoch ms. */
  startedAt: number
  /** When the last segment ends, epoch ms. `null` while the stream is still being written. */
  endedAt: number | null
  /** How far the newest segment is behind the clock while live, in ms. */
  lagMs: number
}

export interface Member {
  streamId: StreamId
  /** The key the operator presses to pick this angle. */
  key: number
  /** Overrides the stream's own label. */
  label: string
  /** Trim added to this stream's timestamps, for writers that are not perfectly aligned. */
  offsetMs: number
}

/** A tag rule: streams with this tag value join the group by themselves. */
export interface TagRule {
  tag: string
  value: string
}

/** A named, ordered set of streams that share one timeline. A fixed list, or a tag rule. */
export interface Group {
  id: string
  name: string
  members: Member[]
  rule: TagRule | null
  createdAt: number
  lastOpenedAt: number | null
}

/** A moment on the timeline. */
export interface Mark {
  /** The exact time on the group's axis, nanoseconds as a decimal string. */
  t: string
  id: string
  groupId: string
  /** Wall-clock time in epoch ms, for showing. The page numbers marks in time order; a mark has no name and no tag (ADR-0004). */
  at: number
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
  at: number
  durationMs: number
  tags: string[]
}

/** The four audio-track switches of an entry, Track 1 to 4. Stored only: the replay flow has no audio yet. */
export type AudioTracks = [boolean, boolean, boolean, boolean]
/** A new entry has Track 1 and 2 on, 3 and 4 off (ADR-0004). */
export const DEFAULT_AUDIO_TRACKS: AudioTracks = [true, true, false, false]

export interface PlaylistItem {
  clipId: string
  /** The camera to play the clip from; the clip's own when left out. */
  streamId?: string
  /** A fraction of real time, 1 (100 %) by default. Its own: there is no control for it yet (ADR-0004). */
  speed: number
  audioTracks: AudioTracks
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
  openLive: { enabled: boolean; url: string }
  /** What a single clip does when it ends (#11); kept in this browser. Hold the last frame when absent. */
  clipEndAction?: EndAction
  /** Seconds after Out (#11), kept in whole frames at the group's frame rate. Absent until set: one second then. */
  framesAfter?: number
}

/** What the studio keeps between visits. */
export interface UserData {
  groups: Group[]
  marks: Mark[]
  clips: Clip[]
  playlists: Playlist[]
  outputs: Output[]
  settings: Settings
  /** The playlist open on the Playlist tab, per group, kept in this browser (#10). */
  openPlaylists?: Record<string, string>
}

export const SPEEDS = [0.25, 0.5, 0.75, 1] as const
