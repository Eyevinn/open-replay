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
 * The name of the camera on air, for the program viewer: `mixer.program` looked up in the status's sources, and read
 * again now and then because a take can come from another operator or from Strom. Read-only: it has no keys (the
 * source keys are #6's).
 */
export function useProgramAngle(groupId: string, status: Running, everyMs = 3000): string | null {
  const [mixer, setMixer] = useState<Mixer>(status.mixer)
  useEffect(() => {
    const id = setInterval(() => {
      replayStatus(groupId).then((s) => s.running && setMixer(s.mixer), () => {})
    }, everyMs)
    return () => clearInterval(id)
  }, [groupId, everyMs])
  return programLabel(status, mixer)
}
