import { useCallback } from 'react'
import { actions, useData } from '../state/store'
import type { EndAction } from '../model'
import { defaultFrames, frameNsOf, framesFromSeconds, framesNs, framesSeconds, secondsShown } from './outputLogic'

export interface OutputSettings {
  /** What a single clip does at its end (kept in this browser). */
  endAction: EndAction
  /** Seconds after Out, in frames at the group's frame rate. */
  frames: number
  frameNs: bigint
  /** The same, as the field shows it. */
  shown: string
  /** The same in ns (BigInt) and in seconds (what the backend takes as `secondsAfter`). */
  ns: bigint
  seconds: number
  setEndAction: (a: EndAction) => void
  /** Stores whatever was typed at once, as whole frames. Answers the frames stored, or null when it was not a number. */
  setSeconds: (s: number) => number | null
}

/** The two per-browser settings of the Output panel (#11) with the group's frame rate (`view.grid.outputFrameNs`). */
export function useOutputSettings(outputFrameNs: number | null | undefined): OutputSettings {
  const { settings } = useData()
  const frameNs = frameNsOf(outputFrameNs)
  const frames = settings.framesAfter ?? defaultFrames(frameNs)
  const setSeconds = useCallback(
    (s: number) => {
      const f = framesFromSeconds(s, frameNs)
      if (f !== null) actions.updateSettings({ framesAfter: f })
      return f
    },
    [frameNs],
  )
  const setEndAction = useCallback((a: EndAction) => actions.updateSettings({ clipEndAction: a }), [])
  return { endAction: settings.clipEndAction ?? 'freeze', frames, frameNs, shown: secondsShown(frames, frameNs), ns: framesNs(frames, frameNs), seconds: framesSeconds(frames, frameNs), setEndAction, setSeconds }
}
