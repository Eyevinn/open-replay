/**
 * The shared state of a running replay and the messages that carry it (the backend's replay socket, `GET /api/v1/replay-sets/:id/ws`, described in
 * the README). The Studio reads the screens' cameras, the group on air and the active screen from here; the playhead, ranges and meters stay on
 * Strom's own replay socket (`../replayV3/`).
 */

import type { EndAction } from '../../model'

export type Screen = 'pgm' | 'prv'
export type Side = 'a' | 'b'

export interface SharedMode {
  state: 'live' | 'playing' | 'paused' | null
  speed: number | null
  behindLiveMs: number | null
}

/** The clip on a screen's clip player: its id (null when the replay was not told one) and the camera it plays from, group-local. */
export interface SharedClip {
  id: string | null
  camera: number | null
}

/** An active playlist run, as the replay says it. The playhead and the rest are read over REST. */
export interface SharedRun {
  playlistId: string
  state: string
  entryId: string | null
  index: number | null
  total: number
}

export interface SharedScreen {
  /** The group that holds the screen's role now. */
  side: Side
  /** The camera on the screen's bus, group-local (the same number as `mixer.program`), or null when it is not known. */
  input: number | null
  mode: SharedMode
  /** Null while the screen is on a camera. */
  clip: SharedClip | null
  /** The speed the dial is set to for the screen's group: a factor, 1 by default, negative backwards. */
  setSpeed: number
  /** The playlist run on this screen, or null. A backend from before it does not say. */
  playlist?: SharedRun | null
}

/** The In point waiting for its Out: `t` in ns on the replay's axis, `at` the wall-clock time in epoch ms. */
export interface SharedInPoint {
  t: string
  at: number
}

export interface SharedState {
  running: boolean
  flowId: string | null
  /** The group on air (PGM). */
  onAir: Side
  /** The screen the operators work on: one per replay set, last writer wins. */
  activeScreen: Screen
  stripSet: number | null
  screens: Record<Screen, SharedScreen>
  /** One per replay set, or null. */
  inPoint: SharedInPoint | null
  /** The graphic layers of program. `loaded`: the running flow has a graphic on it; `on`: it is shown. A backend from before graphics does not say. */
  graphics?: Record<'dsk1' | 'dsk2', { loaded: boolean; on: boolean }>
  /** "At clip end": one per replay set, saved with it. */
  clipEndAction: EndAction
  playlist: SharedRun | null
}

/** One leaf that changed: a dotted path and its new value. */
export interface SharedChange {
  path: string
  value: unknown
}

/** What a client of the socket shows: the state once a snapshot has come, and whether the socket is open and has given it. */
export interface SharedView {
  /** True from a snapshot until the socket closes. While false the page reads by polling and writes over REST. */
  connected: boolean
  /** The last state known; null before the first snapshot. Stale while `connected` is false. */
  state: SharedState | null
  /** Counts the snapshots received: it goes up when the page is opened and after a reconnect. */
  snapshots?: number
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

/** The state after `changes`. Does not modify `state`. A path that does not lead into the state is ignored. */
export function applyChanges(state: SharedState, changes: SharedChange[]): SharedState {
  const next = JSON.parse(JSON.stringify(state)) as Record<string, unknown>
  for (const { path, value } of changes) {
    const keys = path.split('.')
    if (keys.some((k) => UNSAFE.has(k))) continue
    let at: unknown = next
    for (const k of keys.slice(0, -1)) {
      at = at && typeof at === 'object' ? (at as Record<string, unknown>)[k] : undefined
    }
    if (at && typeof at === 'object' && !Array.isArray(at)) (at as Record<string, unknown>)[keys[keys.length - 1]!] = value
  }
  return next as unknown as SharedState
}

/** A refusal over the socket: the same `status` and message the REST route answers in the same case. `status` is 0 for a lost connection or no answer. */
export class SharedCommandError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message)
    this.name = 'SharedCommandError'
  }
}
