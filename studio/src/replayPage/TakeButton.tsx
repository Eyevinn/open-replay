import { useState } from 'react'
import { take, type Mixer } from '../lib/replayApi'
import { toast } from './overlays'
import { usePageKeys } from './pageKeys'

export interface TakeProps {
  groupId: string
  /** Index of the camera on program, and of the one in preview, from the shared poll. */
  program: number | null
  preview: number | null
  /** The mixer as the take left it: what is on program and in preview now. */
  onMixer: (mixer: Mixer) => void
}

/** Whether there is something to take: a source in preview that is not the one on program. */
export const canTake = (program: number | null, preview: number | null): boolean => program !== null && preview !== null && program !== preview

/**
 * Take: cuts the source in preview to program. A camera click with PRV active only previews it (#41); this puts it on
 * air. The old program goes back to preview, as on a mixer, so Take again cuts back. Key T.
 */
export function TakeButton({ groupId, program, preview, onMixer }: TakeProps) {
  const [busy, setBusy] = useState(false)
  const can = canTake(program, preview) && !busy

  const go = async () => {
    if (!can) return
    setBusy(true)
    try {
      onMixer(await take(groupId))
    } catch (e) {
      toast(`Could not take: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }
  usePageKeys({
    t: (e) => {
      if (e.repeat) return undefined
      void go()
      return undefined
    },
  })

  return (
    <button
      type="button"
      className="rp-take"
      disabled={!can}
      title={canTake(program, preview) ? 'Take: cut the preview to program (T)' : 'Nothing to take: put a different camera in preview first (click it with PRV selected)'}
      onClick={() => void go()}
    >
      Take
    </button>
  )
}
