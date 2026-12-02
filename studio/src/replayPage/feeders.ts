import type { Mixer } from '../lib/replayApi'

/** The replay groups that can feed a flow's program: its cameras' (one timeline for every camera), clip player A, clip player B. */
export type Feeder = 'cameras' | 'a' | 'b'

type Players = { player: 'a' | 'b'; index: number }[]

/** What a mixer input is: a camera (the first inputs), or clip player A or B (the two after them). */
export function feederOf(input: number | null, clipPlayers: Players): Feeder | null {
  if (input === null) return null
  const clip = clipPlayers.find((p) => p.index === input)
  return clip ? clip.player : 'cameras'
}

/**
 * Which group feeds a flow's program right now, from its mixer. What is on a screen changes with its mixer: a camera, clip player A
 * (a playlist or a clip), clip player B. The screen's time, controls and timeline follow whatever feeds it, so that a clip or a
 * playlist on a screen does not leave its controls on a player that is not showing. Each flow has its own (ADR-0013).
 */
export const programFeeder = (mixer: Pick<Mixer, 'program'>, clipPlayers: Players): Feeder | null => feederOf(mixer.program, clipPlayers)

/**
 * The clip player a clip or a playlist is cued on in a flow: the one that is on its program already (the new clip replaces what it
 * plays), else A, which is then cut to program. `null` on a flow without clip players (an older replay), where the cameras are cued.
 */
export function runPlayerFor(feeder: Feeder | null, clipPlayers: { player: 'a' | 'b' }[]): 'a' | 'b' | null {
  if (clipPlayers.length === 0) return null
  return feeder === 'a' || feeder === 'b' ? feeder : 'a'
}

/** The TAMS flow id in a player's source (`tams+https://<gateway>/flows/<flow id>`), or null. */
export const flowIdOfSource = (source: string | null | undefined): string | null => (source ? (/\/flows\/([^/?#]+)/.exec(source)?.[1] ?? null) : null)
