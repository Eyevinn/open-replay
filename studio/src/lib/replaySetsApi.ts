import type { CameraEdit, EndAction, ReplaySet, Selector } from '../model'
import { api, ApiError } from './api'
import { chosenLiveMargin } from './liveMargin'
import { overSocket } from './replayShared/live'
import type { SharedInPoint } from './replayShared/state'
import { replayStatus, STOP_TIMEOUT_MS, type ReplayStatus } from './replayApi'

// The replay sets of the Open Replay API (ADR-0006). The Studio keeps no stream ids: the backend finds a set's cameras
// in the store, checks them, and starts the replay only when every camera passes.

export interface CameraReport {
  key: string
  label: string
  flowId: string
  ok: boolean
  /** Why the camera failed the check. */
  reason?: 'not_found' | 'no_video' | 'no_footage' | 'gateway_unreachable'
  message?: string
  width?: number
  height?: number
  /** Its newest recording ended long before the others': it may have stopped. A start is not refused for it. */
  stale?: boolean
}

export interface SetReport {
  ok: boolean
  cameras: CameraReport[]
  /** Problems with the set itself: no camera found, too many. */
  problems: string[]
  /** How long all cameras have footage for together, in ms; 0 when they do not overlap. Absent for one camera. */
  overlapMs?: number
}

/** A start the backend refused because a camera failed the check. `report` says which, and why. */
export class StartRefused extends Error {
  constructor(message: string, readonly report: SetReport) {
    super(message)
  }
}

/** A short line for a report: what is wrong, in the operator's words. */
export function problemLines(report: SetReport): string[] {
  return [...report.problems, ...report.cameras.filter((c) => !c.ok).map((c) => `${c.label}: ${c.message ?? c.reason ?? 'failed the check'}`)]
}

/** The API sends `null` for a layer with no graphic. */
type SetDoc = Omit<ReplaySet, 'createdAt' | 'dsk1' | 'dsk2'> & { dsk1?: string | null; dsk2?: string | null; createdAt: string; rev?: string }

const toSet = (d: SetDoc): ReplaySet => ({ id: d.id, name: d.name, gateway: d.gateway, selector: d.selector, cameras: d.cameras ?? {}, saved: d.saved !== false, ...(d.connectionId ? { connectionId: d.connectionId } : {}), ...(d.outputUri ? { outputUri: d.outputUri } : {}), ...(d.dsk1 ? { dsk1: d.dsk1 } : {}), ...(d.dsk2 ? { dsk2: d.dsk2 } : {}), createdAt: d.createdAt })

export const replaySetsApi = {
  list: async (): Promise<ReplaySet[]> => (await api<SetDoc[]>('/replay-sets')).map(toSet),
  create: async (name: string, selector: Selector, saved = true, connectionId?: string, outputUri?: string, graphics: { dsk1?: string; dsk2?: string } = {}): Promise<ReplaySet> =>
    toSet(await api<SetDoc>('/replay-sets', { method: 'POST', json: { name, selector, ...(saved ? {} : { saved }), ...(connectionId && connectionId !== 'default' ? { connectionId } : {}), ...(outputUri ? { outputUri } : {}), ...graphics } })),
  /** `selector` replaces how the cameras are found; `outputUri: null` removes the output. */
  patch: async (id: string, patch: { name?: string; cameras?: Record<string, CameraEdit>; saved?: boolean; selector?: Selector; outputUri?: string | null; dsk1?: string | null; dsk2?: string | null }): Promise<ReplaySet> =>
    toSet(await api<SetDoc>(`/replay-sets/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch })),
  /** The API stops a running replay first, so this takes as long as a Stop does. */
  remove: (id: string) => api<void>(`/replay-sets/${encodeURIComponent(id)}`, { method: 'DELETE', timeoutMs: STOP_TIMEOUT_MS }),
  /** Find and check the cameras of a selector, without saving it. */
  tryOut: (selector: Selector) => api<SetReport>('/replay-sets/resolve', { method: 'POST', json: { selector } }),
  /** Find and check the cameras of a saved set, without starting anything. */
  check: (id: string) => api<SetReport>(`/replay-sets/${encodeURIComponent(id)}/resolve`, { method: 'POST' }),
}

/**
 * Take (ADR-0019): swap what is on PGM and what is on PRV. A cut: the one switcher's program and preview are swapped in one call, nothing is re-cued.
 * Answers the group on air after the swap; the caller reads the replay's status again.
 */
export const takeReplay = (setId: string) => {
  type Taken = { onAir: 'a' | 'b'; roles: { pgm: 'a' | 'b'; prv: 'a' | 'b' } }
  // Over the replay's socket while it is open, else over REST: the same call on the backend, so the same answer and the same refusals.
  return overSocket<Taken>(setId, 'take') ?? api<Taken>(`/replay-sets/${encodeURIComponent(setId)}/take`, { method: 'POST' })
}

/**
 * The active screen of the replay, shared by every operator on it (last writer wins). The backend also moves the strip to the group that holds the
 * screen's role. Over the replay's socket while it is open, else over REST (`PUT /replay-sets/:id/active-screen`).
 */
export const setActiveScreen = (setId: string, screen: 'pgm' | 'prv') =>
  overSocket<unknown>(setId, 'active_screen', { screen }) ?? api<unknown>(`/replay-sets/${encodeURIComponent(setId)}/active-screen`, { method: 'PUT', json: { screen } })

/**
 * The speed a screen's dial is set to, shared like the active screen (last writer wins); it is only stored, the player is not touched. Over the
 * replay's socket while it is open, else over REST (`PUT /replay-sets/:id/set-speed`).
 */
export const setSetSpeed = (setId: string, screen: 'pgm' | 'prv', speed: number) =>
  overSocket<unknown>(setId, 'set_speed', { screen, speed }) ?? api<unknown>(`/replay-sets/${encodeURIComponent(setId)}/set-speed`, { method: 'PUT', json: { screen, speed } })

/**
 * The In point waiting for its Out, one per replay set and shared by every client on it. Over the replay's socket while it is open, else over
 * REST (`PUT` / `DELETE /replay-sets/:id/in-point`). Saving a clip from it clears it on the backend.
 */
export const setInPoint = (setId: string, point: SharedInPoint) =>
  overSocket<unknown>(setId, 'set_in_point', { ...point }) ?? api<unknown>(`/replay-sets/${encodeURIComponent(setId)}/in-point`, { method: 'PUT', json: point })

export const clearInPoint = (setId: string) =>
  overSocket<unknown>(setId, 'clear_in_point') ?? api<unknown>(`/replay-sets/${encodeURIComponent(setId)}/in-point`, { method: 'DELETE' })

/**
 * "At clip end", one per replay set, shared by every client and saved with the set. Over the replay's socket while it is open, else over REST
 * (`PUT /replay-sets/:id/clip-end-action`).
 */
export const setClipEndAction = (setId: string, endAction: EndAction) =>
  overSocket<unknown>(setId, 'clip_end_action', { endAction }) ?? api<unknown>(`/replay-sets/${encodeURIComponent(setId)}/clip-end-action`, { method: 'PUT', json: { endAction } })

/**
 * Start (or restart) the replay of a set, the program going out over SRT to `srtUri`. The backend finds the cameras again
 * and checks them first; when one fails nothing starts and this throws a `StartRefused` with the report.
 */
export async function startReplay(setId: string, srtUri?: string): Promise<ReplayStatus> {
  try {
    await api(`/replay-sets/${encodeURIComponent(setId)}/playback`, { method: 'PUT', json: { ...(srtUri ? { srtUri } : {}), ...(chosenLiveMargin() !== undefined ? { liveMarginMs: chosenLiveMargin() } : {}) } })
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.body && typeof e.body === 'object' && 'report' in e.body) throw new StartRefused(e.message, (e.body as { report: SetReport }).report)
    throw e
  }
  return replayStatus(setId)
}
