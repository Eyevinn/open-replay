import { useEffect, useState } from 'react'
import { replayStatus, type Mixer, type ReplayStatus } from './replayApi'

type Running = Extract<ReplayStatus, { running: true }>

/** The label of a mixer input: a camera, or a clip player (the inputs after the cameras). */
export function programLabel(status: Running, mixer: Mixer): string | null {
  if (mixer.program === null) return null
  const inputs = [...status.sources, ...status.clipPlayers]
  return inputs.find((s) => s.index === mixer.program)?.label ?? null
}

/**
 * The page's one mixer poll: the status's mixer, read again every 3 s because a take can come from another operator
 * or from Strom. The program viewer's camera name and the Angles row both read this one value.
 */
export function useMixerPoll(groupId: string, status: Running, everyMs = 3000): [Mixer, (m: Mixer) => void] {
  const [mixer, setMixer] = useState<Mixer>({ ...status.mixer, previewCamera: status.previewCamera })
  useEffect(() => {
    const id = setInterval(() => {
      replayStatus(groupId).then((s) => s.running && setMixer({ ...s.mixer, previewCamera: s.previewCamera }), () => {})
    }, everyMs)
    return () => clearInterval(id)
  }, [groupId, everyMs])
  return [mixer, setMixer]
}
