import { useEffect, useRef, useState } from 'react'
import { replayStatus, type Mixer, type ReplayStatus } from './replayApi'
import { ownTakeActive } from './ownTake'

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

/**
 * The page's one mixer poll: each flow's mixer, read again every 3 s because a cut can come from another operator or from Strom.
 * The viewers' camera names and the Angles row both read this one value. `setMixers` takes a flow's mixer at once, after a cut of ours.
 */
export function useMixerPoll(groupId: string, status: Running, everyMs = 3000): [Mixers, (m: Partial<Mixers>) => void] {
  const [mixers, setMixers] = useState<Mixers>({ pgm: status.mixer, prv: status.prv?.mixer ?? { program: null } })
  // A Take swaps which group each screen shows (ADR-0019): the screens' mixers are the other groups' now, so take them from the status at once.
  // `epoch` counts what changes the mixers by itself (a Take, a cut of ours): a poll that began before it holds the old roles and is dropped.
  const epoch = useRef(0)
  const onAir = status.onAir
  useEffect(() => {
    epoch.current++
    setMixers({ pgm: status.mixer, prv: status.prv?.mixer ?? { program: null } })
  }, [onAir]) // eslint-disable-line react-hooks/exhaustive-deps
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
