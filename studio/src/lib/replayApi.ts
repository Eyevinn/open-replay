import { api, API_URL } from './api'
import { overSocketForGroup } from './replayShared/live'

/** An address on the API, whole: the replay screen opens WebSockets and video from it, and those need an absolute address even when the API is this page's own origin. */
const onApi = (path: string) => new URL(`${API_URL}${path}`, window.location.href).href

/** A source (camera) of the running replay: its place in the strip and its name. */
export interface ReplaySource {
  index: number
  label: string
}

/** One camera's rectangle in the strip, in pixels of the strip's picture. */
export interface StripTile {
  index: number
  x: number
  y: number
  width: number
  height: number
}

/** A flow's strip: all its cameras side by side in one picture, 1 or 2 rows, as one WHEP video. */
export interface Strip {
  /** WHEP address of the strip's video. */
  url: string
  width: number
  height: number
  tiles: StripTile[]
}

export interface Mixer {
  /** Index of the source on air in this flow, in the order of `sources`, then the clip players. `null` when unknown. */
  program: number | null
}

/** A camera of the running replay: the TAMS flow it plays and its key in the replay set (null when the replay did not start from a set). */
export interface RunningCamera {
  index: number
  label: string
  flowId: string | null
  key: string | null
}

/** The clip player of a flow, and the input it is on (after the cameras). A flow has one. */
export interface ClipPlayerInput {
  player: 'a'
  index: number
  label: string
}

/** One of a replay's two physical groups in its one Strom flow (ADR-0019). Which of them is on air (PGM) is a role. */
export type Side = 'a' | 'b'

/**
 * One of a replay's two screens (ADR-0019): PGM, which goes to air, and PRV, a second replay of the same cameras to find
 * and prepare a moment on. The replay is one Strom flow with two groups; the backend maps each screen to the group that holds
 * the role now (`side`), so everything here is that group's: its cameras and clip player with their own time, its mixer
 * and its strip of sources. The program video is the program bus's for PGM and the preview bus's for PRV: it does not change on a Take.
 * `group` is the replay group the controller is addressed by, which does.
 */
export interface FlowStatus {
  stromUrl: string
  flowId: string
  state: string
  group: string
  /** The group this screen shows now (`a` or `b`), and the group on air. After a Take they are the other way round. */
  side: Side
  onAir: Side
  /** WHEP address of this screen's picture: the program bus for PGM, the preview bus for PRV. */
  programUrl: string | null
  /** How many audio tracks that video carries apart, for the headphone mixer (#272); 0 or absent: one stereo mix. */
  audioTracks?: number
  /** The cameras' strip video and tiles; null for a flow started before the strip, which has to be started again. */
  strip: Strip | null
  sources: ReplaySource[]
  cameras: RunningCamera[]
  clipPlayers: ClipPlayerInput[]
  mixer: Mixer
  liveMarginMs: number
  srtUri: string | null
  outdated: boolean
}

/** The running replay is PGM's flow, with PRV's under `prv` (null when the replay has none: it was started before they were two flows, and must be started again). */
export type ReplayStatus = { running: false } | ({ running: true } & FlowStatus & { prv: FlowStatus | null })

type PlaybackFlow = { flowId: string; state: string; group: string; side?: Side; onAir?: Side; stromPath: string; programPath?: string; audioTracks?: number; strip?: { path: string; width: number; height: number; tiles: StripTile[] } | null; sources: { index: number; label: string }[]; cameras?: RunningCamera[]; clipPlayers?: ClipPlayerInput[]; mixer: Mixer; liveMarginMs: number; srtUri: string | null; outdated: boolean }
type Playback = { running: false } | ({ running: true } & PlaybackFlow)

/** The group id that addresses a replay's PRV flow in the API: the replay's own id with `-prv` (ADR-0013). */
export const prvGroupOf = (groupId: string) => `${groupId}-prv`

/**
 * The labels of a flow's cameras without the production name they all start with: `Demo Production – Skate 1` and
 * `Demo Production – Skate 2` become `Skate 1` and `Skate 2`. Only a prefix up to ` – ` that every label shares is cut, and only
 * when there are two or more labels, so a lone camera keeps its full name.
 */
export function withoutSharedProduction<T extends { label: string }>(items: T[]): T[] {
  const sep = ' – '
  const prefixOf = (l: string) => (l.indexOf(sep) > 0 ? l.slice(0, l.indexOf(sep)) : null)
  const first = items[0] ? prefixOf(items[0].label) : null
  if (items.length < 2 || !first || !items.every((i) => prefixOf(i.label) === first && i.label.length > first.length + sep.length)) return items
  return items.map((i) => ({ ...i, label: i.label.slice(first.length + sep.length) }))
}

/** The API hands out paths on itself (under its Strom proxy prefix); the controller and the video players want full addresses. */
const flowOf = (p: PlaybackFlow): FlowStatus => ({
  flowId: p.flowId,
  state: p.state,
  group: p.group,
  side: p.side ?? 'a',
  onAir: p.onAir ?? 'a',
  stromUrl: onApi(p.stromPath),
  programUrl: p.programPath ? onApi(p.programPath) : null, // absent on a backend from before the program video
  audioTracks: p.audioTracks ?? 0,
  strip: p.strip ? { url: onApi(p.strip.path), width: p.strip.width, height: p.strip.height, tiles: p.strip.tiles } : null,
  sources: withoutSharedProduction(p.sources),
  cameras: withoutSharedProduction(p.cameras ?? []),
  mixer: p.mixer,
  clipPlayers: p.clipPlayers ?? [],
  liveMarginMs: p.liveMarginMs,
  srtUri: p.srtUri,
  outdated: p.outdated,
})

const resolve = (p: Playback, prv: Playback | null = null): ReplayStatus => {
  if (!p.running) return p
  const own = flowOf(p)
  const second = prv?.running ? flowOf(prv) : null
  // A replay with no PRV flow predates the split: it cannot be driven here until it is started again.
  return { running: true, ...own, outdated: own.outdated || second === null || second.outdated, prv: second }
}

const path = (groupId: string) => `/groups/${encodeURIComponent(groupId)}/playback`

/** A replay's status: its PGM flow, and its PRV flow's with it. */
export const replayStatus = async (groupId: string) => {
  const pgm = await api<Playback>(path(groupId))
  if (!pgm.running) return resolve(pgm)
  return resolve(pgm, await api<Playback>(path(prvGroupOf(groupId))).catch(() => null))
}

// A replay is started from its replay set: `startReplay` in `replaySetsApi.ts`.

/** The ids of the replays running on Strom now, in one call. */
export const runningReplays = async (): Promise<string[]> => (await api<{ groups: string[] }>('/playback/running')).groups

/**
 * How long the Studio waits for a Stop. The API gives up on its own Stop after 30 s (`limits.workMs`), so this is longer and an answer from the API,
 * an error included, arrives before the Studio gives up.
 */
export const STOP_TIMEOUT_MS = 40_000

export const stopReplay = async (groupId: string) => resolve(await api<Playback>(path(groupId), { method: 'DELETE', timeoutMs: STOP_TIMEOUT_MS }))

/**
 * Cut a source of a flow straight to its program: what a camera click does. Address PGM's flow by the replay's id and PRV's by
 * `prvGroupOf(id)`; the other flow is not touched (ADR-0013).
 */
export const cutToProgram = (groupId: string, source: number) =>
  overSocketForGroup<Mixer>(groupId, 'cut', { source }) ?? api<Mixer>(`${path(groupId)}/program`, { method: 'PUT', json: { source } })

// ---- Clips and playlists on the clip players of a group's replay ----
// A replay flow has one clip player.

export type PlayerId = 'a'

/** A playlist as the backend's runner is playing it. */
export interface PlaylistRun {
  running: boolean
  state?: 'running' | 'paused' | 'held' | 'finished' | 'stopped' | 'failed'
  /** Where the player is, in ms at the entry's speed (ADR-0005); null while Strom has no cursor. Only on a read. */
  playhead?: { entryElapsedMs: number; entryRemainingMs: number; playlistRemainingMs: number } | null
  playlistId?: string
  /** The `entryId` of the entry playing, which survives a reorder (ADR-0016); null before the first starts. Absent from a backend that predates it. */
  entryId?: string | null
  /** Its position in the playlist as it is now, from 0. */
  index?: number | null
  total?: number
  queued?: number
  round?: number
  /** Clips the playlist names that no longer exist; they are left out. */
  skipped?: string[]
  error?: string
}

const player = (p: PlayerId) => `?player=${p}`

export const playlistRun = (groupId: string, p: PlayerId = 'a') => api<PlaylistRun>(`${path(groupId)}/playlist${player(p)}`)
/** Starts the playlist at its first entry. `secondsAfter` is held after the last entry's Out; `program` cuts the player to the flow's program when it has started. `startIndex` (ADR-0005, from 0) starts at that stored entry; it is left out when 0. */
export const playPlaylist = (groupId: string, playlistId: string, p: PlayerId = 'a', o: { program?: boolean; secondsAfter?: number; startIndex?: number } = {}) =>
  api<PlaylistRun>(`${path(groupId)}/playlist${player(p)}`, {
    method: 'PUT',
    json: { playlistId, ...(o.program ? { program: true } : {}), ...(o.secondsAfter !== undefined ? { secondsAfter: o.secondsAfter } : {}), ...(o.startIndex ? { startIndex: o.startIndex } : {}) },
  })
export const stopPlaylist = (groupId: string, p: PlayerId = 'a') => api<PlaylistRun>(`${path(groupId)}/playlist${player(p)}`, { method: 'DELETE' })
/** Holds the playing entry where it is; the queue stays (409 when no run is going or it cannot pause). */
export const pausePlaylist = (groupId: string, p: PlayerId = 'a') => api<PlaylistRun>(`${path(groupId)}/playlist/pause${player(p)}`, { method: 'POST' })
/** Plays on from where the run was held, at the entry's speed (409 when it is not paused). */
export const resumePlaylist = (groupId: string, p: PlayerId = 'a') => api<PlaylistRun>(`${path(groupId)}/playlist/resume${player(p)}`, { method: 'POST' })

/** Put a clip on a clip player: from its own camera, or another camera at the same range. It waits on its first frame unless `play`. */
export const cueClip = (groupId: string, clipId: string, o: { streamId?: string; play?: boolean; speed?: number; player?: PlayerId; program?: boolean; keepPosition?: boolean; endAction?: 'freeze' | 'live' | 'loop'; secondsAfter?: number } = {}) => {
  // `program` cuts the player to the flow's program once the clip is cued.
  const json = { clipId, ...(o.streamId ? { streamId: o.streamId } : {}), play: o.play ?? false, ...(o.speed ? { speed: o.speed } : {}), ...(o.program ? { program: true } : {}), ...(o.keepPosition ? { keepPosition: true } : {}), ...(o.endAction && o.endAction !== 'freeze' ? { endAction: o.endAction } : {}), ...(o.secondsAfter ? { secondsAfter: o.secondsAfter } : {}) }
  type Cued = { player: PlayerId; clipId: string; streamId: string; playing: boolean }
  // Over the replay's socket while it is open (the `cue` command with a `clipId`, the clip route's own body), else over REST.
  return overSocketForGroup<Cued>(groupId, 'cue', json) ?? api<Cued>(`${path(groupId)}/clip${player(o.player ?? 'a')}`, { method: 'PUT', json })
}
export const clearClip = (groupId: string, p: PlayerId = 'a') => api<{ cleared: boolean }>(`${path(groupId)}/clip${player(p)}`, { method: 'DELETE' })
