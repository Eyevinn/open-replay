import type { Mixer } from '../lib/replayApi'

/** The replay groups a screen can be fed by: the cameras' (one timeline for every camera), clip player A, clip player B. */
export type Feeder = 'cameras' | 'a' | 'b'

/** What a mixer input is: a camera (the first inputs), or clip player A or B (the two after them). */
export function feederOf(input: number | null, clipPlayers: { player: 'a' | 'b'; index: number }[]): Feeder | null {
  if (input === null) return null
  const clip = clipPlayers.find((p) => p.index === input)
  return clip ? clip.player : 'cameras'
}

export interface ScreenFeeders {
  /** The group the program output comes from, and the one the preview output comes from. */
  pgm: Feeder | null
  prv: Feeder | null
  /** PRV has a player of its own: it is fed by another group than PGM. Two screens on the cameras share one timeline, so PRV then only mirrors PGM. */
  prvOwn: boolean
}

/**
 * Which group feeds each screen right now, from the mixer (ADR-0007). What is on air changes with the mixer: a camera, clip
 * player A (a playlist), clip player B (a camera at its own time, or a clip). The screen's time, controls and timeline follow
 * whatever feeds it, so that a Take or a playlist on program does not leave PGM's controls on a player that is not on air.
 */
export function screenFeeders(mixer: Pick<Mixer, 'program' | 'preview'>, clipPlayers: { player: 'a' | 'b'; index: number }[]): ScreenFeeders {
  const pgm = feederOf(mixer.program, clipPlayers)
  const prv = feederOf(mixer.preview, clipPlayers)
  return { pgm, prv, prvOwn: prv !== null && prv !== pgm }
}

type Players = { player: 'a' | 'b' }[]

/**
 * The clip player that feeds PRV (ADR-0007): the one that is not on program. Clip player B normally; clip player A once B has been
 * taken and is on air, so that PRV always has a player of its own to cue on. `null` on a replay without clip player B, or while B is
 * on air and there is no A.
 */
export function prvPlayerFor(feeders: Pick<ScreenFeeders, 'pgm'>, clipPlayers: Players): 'a' | 'b' | null {
  const has = (p: 'a' | 'b') => clipPlayers.some((c) => c.player === p)
  if (!has('b')) return null
  if (feeders.pgm === 'b') return has('a') ? 'a' : null
  return 'b'
}

/**
 * The clip player a playlist runs on for a screen. The page asks for 'pgm' only (#20: Play playlist always goes to PGM). PGM's is the clip player that is on program already (a Take put it
 * there: the playlist then replaces what it plays, and PRV's player is not borrowed), else A, which is cut to program. PRV's is its
 * own player (`prvPlayerFor`), which plays in preview and is put on air by Take. Without a clip player B (an older replay) it is A
 * whatever is selected. `null` when PRV has no player.
 */
export function runPlayerFor(screen: 'pgm' | 'prv', feeders: Pick<ScreenFeeders, 'pgm'>, clipPlayers: Players): 'a' | 'b' | null {
  if (screen === 'pgm') return feeders.pgm === 'a' || feeders.pgm === 'b' ? feeders.pgm : 'a'
  if (!clipPlayers.some((c) => c.player === 'b')) return 'a'
  return prvPlayerFor(feeders, clipPlayers)
}

/** The TAMS flow id in a player's source (`tams+https://<gateway>/flows/<flow id>`), or null. */
export const flowIdOfSource = (source: string | null | undefined): string | null => (source ? (/\/flows\/([^/?#]+)/.exec(source)?.[1] ?? null) : null)
