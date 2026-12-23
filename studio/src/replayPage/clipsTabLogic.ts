// The Clips tab (#9 part A): the rules that need no React. Times are nanosecond strings on the group's axis.
import type { TagDoc } from '../lib/libraryApi'
import type { Clip } from '../model'
import { addMs, TAI_AHEAD_OF_UTC_MS } from '../lib/replayV3/ns'
import type { ReplayView } from '../lib/replayV3/types'

export type SideTab = 'clips' | 'playlist' | 'marks'
const TAB_KEY = 'open-replay.replay.sideTab'

/** The open tab; the Clips tab on a first visit (nothing kept), when the kept value is not a tab, or when storage cannot be read. */
export function loadTab(): SideTab {
  try {
    const v = localStorage.getItem(TAB_KEY)
    return v === 'playlist' || v === 'marks' ? v : 'clips'
  } catch {
    return 'clips'
  }
}
export function saveTab(t: SideTab): void {
  try {
    localStorage.setItem(TAB_KEY, t)
  } catch {
    // private mode or full storage: the tab is just not kept
  }
}

const COMPACT_KEY = 'open-replay.replay.clipsCompact'

/** Whether the Clips tab shows one line per clip (#256); the expanded rows when nothing is kept or storage cannot be read. */
export function loadCompact(): boolean {
  try {
    return localStorage.getItem(COMPACT_KEY) === '1'
  } catch {
    return false
  }
}
export function saveCompact(on: boolean): void {
  try {
    localStorage.setItem(COMPACT_KEY, on ? '1' : '0')
  } catch {
    // private mode or full storage: the choice is just not kept
  }
}

const createdMs = (c: Clip): number => {
  const t = c.createdAt ? Date.parse(c.createdAt) : NaN
  return Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t
}

/**
 * Where a clip goes in the list, on the group's axis (ns). A camera clip: its In. An imported clip: when it was imported (`createdAt`,
 * UTC, moved to TAI), since its stored In is a day before the import (#306); its In when it has no readable `createdAt`.
 */
const listTime = (c: Clip): bigint => {
  const made = c.imported && c.createdAt ? Date.parse(c.createdAt) : NaN
  return BigInt(Number.isNaN(made) ? c.inT : addMs('0', made + TAI_AHEAD_OF_UTC_MS))
}

/**
 * Newest first by In time (an imported clip by its import time), compared as BigInt (never as a number: the times are too long). Clips with the same time come in the
 * order they were made, oldest first (`createdAt`, then the server's number), so a clip's other angles follow it (#57). A clip with no
 * `createdAt` counts as the newest. A copy; the input is untouched.
 */
export function sortClips(clips: readonly Clip[]): Clip[] {
  return [...clips].sort((a, b) => {
    const x = listTime(a)
    const y = listTime(b)
    if (x !== y) return x < y ? 1 : -1
    return createdMs(a) - createdMs(b) || a.number - b.number || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  })
}

/** The speed a clip plays at when it is played: its saved speed (ADR-0015), 1 for an old clip without one. Never the fader's. */
export const savedSpeed = (c: Pick<Clip, 'speed'> | null | undefined): number => c?.speed ?? 1


/** The filter row's tags: most used first, then A to Z. A copy; the server's list (A to Z) is untouched. */
export function orderTags(tags: readonly TagDoc[]): TagDoc[] {
  return [...tags].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** The clips that carry `tag`, or all of them when no tag is active. */
export const filterClips = (clips: readonly Clip[], tag: string | null): Clip[] => (tag === null ? [...clips] : clips.filter((c) => c.tags.includes(tag)))

/** The active tag if it is still in the list, else null (All): a deleted or renamed-away tag drops the filter. */
export const liveFilter = (active: string | null, names: readonly string[]): string | null => (active !== null && names.includes(active) ? active : null)

/** What a clip player does with a clip (#60): which clip it holds, whether it is rolling, and the Clips tab bar's three times (ms). */
export interface ClipRun {
  clipId: string
  /** The screen whose clip player holds the clip: Stop acts on that player, not on the selected screen (ADR-0013). */
  screen: 'pgm' | 'prv'
  /** Rolling forward on the clip, not paused, held at the end or live. */
  playing: boolean
  totalMs: number
  playedMs: number
}

const NS_PER_MS = 1_000_000n
const msBetween = (to: string, from: string): number => Number((BigInt(to) - BigInt(from)) / NS_PER_MS)

/**
 * The clip a player holds: the one the page put there (`heldId`), or after a refresh the clip whose In is the player's cue In (the rule the
 * API uses for a held clip). Compared as BigInt. Null when the player holds none.
 */
export function clipOnPlayer(view: Pick<ReplayView, 'motion'>, clips: readonly Clip[], heldId: string | null): Clip | null {
  const cueIn = view.motion.cue?.in.t
  if (!cueIn) return null
  const held = heldId !== null ? clips.find((c) => c.id === heldId) : undefined
  if (held && BigInt(held.inT) === BigInt(cueIn)) return held
  return clips.find((c) => BigInt(c.inT) === BigInt(cueIn)) ?? null
}

/**
 * The run of a clip on a player. `speed` is the speed the clip plays at: the player's while it is above 0, else `lastSpeed` (the last one
 * above 0). Total = length / speed; Played = (cursor - cue In) / speed clamped to [0, Total] (which also covers the Seconds-after tail);
 * never NaN.
 */
export function clipRun(view: Pick<ReplayView, 'motion'>, clip: Clip, lastSpeed: number, screen: 'pgm' | 'prv' = 'pgm'): ClipRun {
  const { speed: now, cue, cursor, live } = view.motion
  const rolling = typeof now === 'number' && Number.isFinite(now) && now > 0
  const f = rolling ? now : Number.isFinite(lastSpeed) && lastSpeed > 0 ? lastSpeed : 1
  const lengthMs = Math.max(0, msBetween(clip.outT, clip.inT))
  const totalMs = lengthMs / f
  const at = cursor && cue ? msBetween(cursor.at.t, cue.in.t) : 0
  const playedMs = Math.min(totalMs, Math.max(0, at / f))
  const beforeOut = cursor && cue ? BigInt(cursor.at.t) < BigInt(cue.out.t) : false
  return { clipId: clip.id, screen, playing: rolling && live !== true && beforeOut, totalMs, playedMs }
}

/** Of the runs on the screens (the active screen's first): one that is playing, else the first that holds a clip. */
export function pickRun(runs: readonly (ClipRun | null)[]): ClipRun | null {
  const held = runs.filter((r): r is ClipRun => r !== null)
  return held.find((r) => r.playing) ?? held[0] ?? null
}

/** A clip's length in ms of wall clock at its saved speed (a 2 s clip at 50 % is 4 s). */
export const clipMs = (c: Pick<Clip, 'inT' | 'outT' | 'speed'>): number => {
  const s = c.speed ?? 1
  return Math.max(0, msBetween(c.outT, c.inT)) / (s > 0 ? s : 1)
}

/** The bar's times: the clip a player holds, else the selected clip's length with nothing played, else zeros. */
export function barTimes(run: ClipRun | null, selected: Pick<Clip, 'inT' | 'outT' | 'speed'> | null): { total: number; played: number; left: number } {
  if (run) return { total: run.totalMs, played: run.playedMs, left: Math.max(0, run.totalMs - run.playedMs) }
  const total = selected ? clipMs(selected) : 0
  return { total, played: 0, left: total }
}
