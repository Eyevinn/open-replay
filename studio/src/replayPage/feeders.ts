import type { Mixer } from '../lib/replayApi'

/** The replay groups that can feed a flow's program: its cameras' (one timeline for every camera), or its clip player (`a`). */
export type Feeder = 'cameras' | 'a'

type Players = { player: 'a'; index: number }[]

/** What an input of the strip switcher is: a camera (the first inputs), or the clip player (the one after them). */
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
 * The clip player a clip or a playlist is cued on in a flow: its one, which is then cut to program (a new clip replaces what it
 * plays). `null` on a flow without a clip player (an older replay), where the cameras are cued.
 */
export function runPlayerFor(_feeder: Feeder | null, clipPlayers: { player: 'a' }[]): 'a' | null {
  return clipPlayers.length === 0 ? null : 'a'
}

/** The TAMS flow id in a player's source (`tams+https://<gateway>/flows/<flow id>`), or null. */
export const flowIdOfSource = (source: string | null | undefined): string | null => (source ? (/\/flows\/([^/?#]+)/.exec(source)?.[1] ?? null) : null)
