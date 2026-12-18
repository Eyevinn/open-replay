import { useCallback } from 'react'
import { actions, useData } from '../state/store'
import type { Clip, EndAction } from '../model'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import { toast } from './overlays'
import { defaultFrames, frameNsOf, framesFromSeconds, framesNs, framesSeconds, outAfter, secondsShown } from './outputLogic'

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

/**
 * A single clip is playing on PGM: Strom holds its cue and moves. A change of the end action or of Seconds after goes to it
 * as a new `play` with the same speed. Nothing is sent when no clip plays (`open` null, no cue, or stopped).
 */
export function resendPlay(client: Pick<ReplayV3Client, 'send'>, view: ReplayView, open: Clip | null, endAction: EndAction, frames: number, frameNs: bigint): void {
  const { cue, speed } = view.motion
  if (!open || !cue || !speed) return
  void Promise.resolve(client.send({ cmd: 'play', speed, until: { t: outAfter(open.outT, frames, frameNs) }, end_action: endAction })).catch((e: unknown) => toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))
}
