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

/**
 * The clip player a playlist runs on for the selected screen: PGM's is A (it is taken, so it goes on air), PRV's is B (it plays in
 * preview and Take puts it on air). `null` when PRV is selected but B is what is on program (after a Take): PRV has no player to run
 * it on. Without a clip player B (an older replay) it is A whatever is selected.
 */
export function runPlayerFor(screen: 'pgm' | 'prv', feeders: Pick<ScreenFeeders, 'pgm'>, hasPlayerB: boolean): 'a' | 'b' | null {
  if (!hasPlayerB || screen === 'pgm') return 'a'
  return feeders.pgm === 'b' ? null : 'b'
}

/**
 * Whether a camera picked for PRV goes onto clip player B (a time of its own, ADR-0007). Not when B is what is on program, after a
 * Take: cueing B would change the program, so PRV then goes by the mixer's preview. Not on a replay without clip player B either.
 */
export const prvUsesB = (feeders: Pick<ScreenFeeders, 'pgm'>, hasPlayerB: boolean): boolean => hasPlayerB && feeders.pgm !== 'b'
