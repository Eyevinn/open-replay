import { api, API_URL } from './api'

/** An address on the API, whole: the replay screen opens WebSockets and video from it, and those need an absolute address even when the API is this page's own origin. */
const onApi = (path: string) => new URL(`${API_URL}${path}`, window.location.href).href

/** A source of the running replay, with its own video. */
export interface ReplaySource {
  index: number
  label: string
  /** WHEP address of this source's video. */
  url: string
}

export interface Mixer {
  /** Index of the source on air, in the order of `sources`. `null` when unknown. */
  program: number | null
  /** Index of the source in preview. */
  preview: number | null
  /** The camera PRV shows at a time of its own on clip player B (ADR-0007), by index in the sources; null when PRV shows anything else. */
  previewCamera?: number | null
}

/** A camera of the running replay: the TAMS flow it plays and its key in the replay set (null when the replay did not start from a set). */
export interface RunningCamera {
  index: number
  label: string
  flowId: string | null
  key: string | null
}

/** A clip player of the replay, and the mixer input it is on (after the cameras). */
export interface ClipPlayerInput {
  player: 'a' | 'b'
  index: number
  label: string
}

export type ReplayStatus =
  | { running: false }
  | { running: true; stromUrl: string; flowId: string; state: string; group: string; previewUrl: string; programUrl: string | null; sources: ReplaySource[]; cameras: RunningCamera[]; previewCamera: number | null; clipPlayers: ClipPlayerInput[]; mixer: Mixer; liveMarginMs: number; srtUri: string | null; outdated: boolean }

type Playback =
  | { running: false }
  | { running: true; flowId: string; state: string; group: string; stromPath: string; previewPath: string; programPath?: string; sources: { index: number; label: string; path: string }[]; cameras?: RunningCamera[]; previewCamera?: number | null; clipPlayers?: ClipPlayerInput[]; mixer: Mixer; liveMarginMs: number; srtUri: string | null; outdated: boolean }

/** The API hands out paths on itself (under its Strom proxy prefix); the controller and the video players want full addresses. */
const resolve = (p: Playback): ReplayStatus =>
  p.running
    ? {
        running: true,
        flowId: p.flowId,
        state: p.state,
        group: p.group,
        stromUrl: onApi(p.stromPath),
        previewUrl: onApi(p.previewPath),
        programUrl: p.programPath ? onApi(p.programPath) : null, // absent on a backend from before the program video
        sources: p.sources.map((s) => ({ index: s.index, label: s.label, url: onApi(s.path) })),
        cameras: p.cameras ?? [],
        previewCamera: p.previewCamera ?? null,
        mixer: p.mixer,
        clipPlayers: p.clipPlayers ?? [],
        liveMarginMs: p.liveMarginMs,
        srtUri: p.srtUri,
        outdated: p.outdated,
      }
    : p

const path = (groupId: string) => `/groups/${encodeURIComponent(groupId)}/playback`

export const replayStatus = async (groupId: string) => resolve(await api<Playback>(path(groupId)))

// A replay is started from its replay set: `startReplay` in `replaySetsApi.ts`.

/** The ids of the replays running on Strom now, in one call. */
export const runningReplays = async (): Promise<string[]> => (await api<{ groups: string[] }>('/playback/running')).groups

export const stopReplay = async (groupId: string) => resolve(await api<Playback>(path(groupId), { method: 'DELETE' }))

/** Put a source in preview. It stays off air until it is taken. */
export const setPreview = (groupId: string, source: number) => api<Mixer>(`${path(groupId)}/preview`, { method: 'PUT', json: { source } })

/**
 * Show a camera in PRV at a time of its own: clip player B plays it from where the cameras' replay is (ADR-0007). PRV's
 * transport then drives clip player B. The cameras' replay, which PGM shows, is not touched.
 */
export const previewCameraAt = (groupId: string, source: number) =>
  api<{ player: PlayerId; source: number; at: string; playing: boolean; stoppedPlaylist?: boolean }>(`${path(groupId)}/preview/camera`, { method: 'PUT', json: { source } })

/**
 * Cut a source straight to program and leave the preview as it is: what a camera click with PGM selected does. Unlike Take, it does
 * not swap, so the picture in PRV stays where it was and the same camera can be on both.
 */
export const cutToProgram = (groupId: string, source: number) => api<Mixer>(`${path(groupId)}/program`, { method: 'PUT', json: { source } })

/** Send the source in preview out as the program. */
export const take = (groupId: string) => api<Mixer>(`${path(groupId)}/take`, { method: 'POST' })

// ---- Clips and playlists on the clip players of a group's replay ----
// A replay flow gets its clip players (A and B) in a later version; until then these answer 409 and say so.

export type PlayerId = 'a' | 'b'

/** A playlist as the backend's runner is playing it. */
export interface PlaylistRun {
  running: boolean
  state?: 'running' | 'finished' | 'stopped' | 'failed'
  playlistId?: string
  /** The item playing, from 0. */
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
/** Starts the playlist at its first entry. `secondsAfter` is held after the last entry's Out; `preview` (the backend's default is true) shows the player in preview; `program` cuts it to program when it has started, leaving the preview as it is. `startIndex` (ADR-0005, from 0) starts at that stored entry; it is left out when 0. */
export const playPlaylist = (groupId: string, playlistId: string, p: PlayerId = 'a', o: { preview?: boolean; program?: boolean; secondsAfter?: number; startIndex?: number } = {}) =>
  api<PlaylistRun>(`${path(groupId)}/playlist${player(p)}`, {
    method: 'PUT',
    json: { playlistId, ...(o.preview !== undefined ? { preview: o.preview } : {}), ...(o.program ? { program: true } : {}), ...(o.secondsAfter !== undefined ? { secondsAfter: o.secondsAfter } : {}), ...(o.startIndex ? { startIndex: o.startIndex } : {}) },
  })
export const stopPlaylist = (groupId: string, p: PlayerId = 'a') => api<PlaylistRun>(`${path(groupId)}/playlist${player(p)}`, { method: 'DELETE' })

/** Put a clip on a clip player: from its own camera, or another camera at the same range. It waits on its first frame unless `play`. */
export const cueClip = (groupId: string, clipId: string, o: { streamId?: string; play?: boolean; speed?: number; player?: PlayerId; program?: boolean } = {}) =>
  api<{ player: PlayerId; clipId: string; streamId: string; playing: boolean }>(`${path(groupId)}/clip${player(o.player ?? 'b')}`, {
    method: 'PUT',
    // `program` cuts the player to program once the clip is cued and leaves the preview as it is, so PRV is not shown it too.
    json: { clipId, ...(o.streamId ? { streamId: o.streamId } : {}), play: o.play ?? false, ...(o.speed ? { speed: o.speed } : {}), ...(o.program ? { program: true, preview: false } : {}) },
  })
export const clearClip = (groupId: string, p: PlayerId = 'b') => api<{ cleared: boolean }>(`${path(groupId)}/clip${player(p)}`, { method: 'DELETE' })
