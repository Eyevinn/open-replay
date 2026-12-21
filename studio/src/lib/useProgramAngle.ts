import { useEffect, useRef, useState } from 'react'
import { replayStatus, type Mixer, type ReplayStatus } from './replayApi'
import { ownTakeActive } from './ownTake'
import type { SharedState } from './replayShared/state'

type Running = Extract<ReplayStatus, { running: true }>

/** The label of a mixer input: a camera, or a clip player (the inputs after the cameras). */
export function programLabel(flow: Pick<Running, 'sources' | 'clipPlayers'>, mixer: Mixer): string | null {
  if (mixer.program === null) return null
  const inputs = [...flow.sources, ...flow.clipPlayers]
  return inputs.find((s) => s.index === mixer.program)?.label ?? null
}

/** What is on air in each of a replay's two flows. */
export interface Mixers {
  pgm: Mixer
  prv: Mixer
}

/** How often the mixers are read from the status while the shared socket is up (a check), and while it is down (the fallback, ADR-0025). */
export const CHECK_POLL_MS = 10_000
export const FALLBACK_POLL_MS = 3000

/**
 * The page's one view of the mixers. With the shared socket up (`shared` is its state) they come from it, so a cut from another operator or a
 * Stream Deck shows at once, and the status is read only every 10 s as a check. While the socket is down (`shared` is null) the status is read
 * every 3 s as before. The viewers' camera names and the Angles row both read this one value. `setMixers` takes a flow's mixer at once, after a cut of ours.
 */
export function useMixerPoll(groupId: string, status: Running, { shared = null, fallbackMs = FALLBACK_POLL_MS, checkMs = CHECK_POLL_MS }: { shared?: SharedState | null; fallbackMs?: number; checkMs?: number } = {}): [Mixers, (m: Partial<Mixers>) => void] {
  const [mixers, setMixers] = useState<Mixers>({ pgm: status.mixer, prv: status.prv?.mixer ?? { program: null } })
  // A Take swaps which group each screen shows (ADR-0019): the screens' mixers are the other groups' now, so take them from the status at once.
  // `epoch` counts what changes the mixers by itself (a Take, a cut of ours, the socket): a poll that began before it holds the old roles and is dropped.
  const epoch = useRef(0)
  const onAir = status.onAir
  useEffect(() => {
    epoch.current++
    setMixers({ pgm: status.mixer, prv: status.prv?.mixer ?? { program: null } })
  }, [onAir]) // eslint-disable-line react-hooks/exhaustive-deps
  // The socket's cameras: a screen whose input the socket does not say is left as it is.
  const live = shared?.running ? shared : null
  const pgmInput = live?.screens.pgm.input ?? null
  const prvInput = live?.screens.prv.input ?? null
  useEffect(() => {
    if (pgmInput === null && prvInput === null) return
    epoch.current++
    setMixers((cur) => {
      const pgm = pgmInput === null || cur.pgm.program === pgmInput ? cur.pgm : { program: pgmInput }
      const prv = prvInput === null || cur.prv.program === prvInput ? cur.prv : { program: prvInput }
      return pgm === cur.pgm && prv === cur.prv ? cur : { pgm, prv }
    })
  }, [pgmInput, prvInput])
  const everyMs = live ? checkMs : fallbackMs
  useEffect(() => {
    const id = setInterval(() => {
      const began = epoch.current
      replayStatus(groupId).then((s) => s.running && began === epoch.current && !ownTakeActive() && setMixers({ pgm: s.mixer, prv: s.prv?.mixer ?? { program: null } }), () => {})
    }, everyMs)
    return () => clearInterval(id)
  }, [groupId, everyMs])
  return [
    mixers,
    (m) => {
      epoch.current++
      setMixers((cur) => ({ ...cur, ...m }))
    },
  ]
}
