import { useCallback, useMemo, useRef, useState } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { epochMs } from '../lib/replayV3/ns'
import type { Clip } from '../model'
import { actions, useData } from '../state/store'
import { markOutAt, NO_MARKING, shownOut, withIn, type Marking } from './clipsLogic'
import { toast } from './overlays'

/** What the transport and the timeline need for Mark In, Mark Out and the group's clips. */
export interface ClippingCtl {
  /** The pending In (null when none) and the remembered Out, as the flags show them. */
  inT: string | null
  outT: string | null
  /** The group's saved clips, drawn as bars above the timeline. */
  clips: Clip[]
  markIn: () => void
  markOut: () => void
  /** Click on a clip bar. #7 part C opens the clip in edit mode; until then it does nothing. */
  openClip: (clip: Clip) => void
}

export interface SaveClipInput {
  groupId: string
  streamId: string
  inT: string
  outT: string
  /** Wall-clock time of the In, for display. */
  at: number
}

/**
 * Saves a clip through the store (and so the library API) and answers with it, named `Clip N` from the server's
 * number. Shared: #8's Clip button calls it too.
 */
export async function saveClip(c: SaveClipInput): Promise<Clip> {
  return actions.saveClip({ groupId: c.groupId, streamId: c.streamId, inT: c.inT, outT: c.outT, at: c.at, durationMs: Number((BigInt(c.outT) - BigInt(c.inT)) / 1_000_000n) })
}

/**
 * Mark In and Mark Out of a group (no clip open). `streamId` is asked when a clip is saved: the camera selected at
 * that moment, or null when none is known.
 */
export function useClipping(groupId: string, client: Pick<ReplayV3Client, 'send'>, streamId: () => string | null): ClippingCtl {
  const { clips: all } = useData()
  const clips = useMemo(() => all.filter((c) => c.groupId === groupId), [all, groupId])
  const [marking, setMarking] = useState<Marking>(NO_MARKING)
  // Keys can come faster than renders, so the marking is also kept here, updated at once.
  const now = useRef<Marking>(NO_MARKING)
  const set = useCallback((m: Marking) => {
    now.current = m
    setMarking(m)
  }, [])
  const streamRef = useRef(streamId)
  streamRef.current = streamId

  /** The frame on screen, from Strom's `mark`: In and Out are that frame. */
  const point = useCallback(async () => {
    try {
      const r = await client.send({ cmd: 'mark' })
      if (!r) return null
      if (!r.mark) {
        toast('Could not mark: no time came back')
        return null
      }
      return r.mark.at
    } catch (e) {
      toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
  }, [client])

  const markIn = useCallback(() => {
    void (async () => {
      const at = await point()
      if (at) set(withIn(now.current, at.t, epochMs(at)))
    })()
  }, [point, set])

  const markOut = useCallback(() => {
    void (async () => {
      const at = await point()
      if (!at) return
      const r = markOutAt(now.current, at.t)
      if (!('save' in r)) {
        set(r.marking)
        return void toast('Set Mark In first')
      }
      const sid = streamRef.current()
      if (!sid) return void toast('Could not save the clip: no camera is selected')
      set(NO_MARKING) // cleared at once, so the next In can be set while the server answers
      try {
        const clip = await saveClip({ groupId, streamId: sid, inT: r.save.inT, outT: r.save.outT, at: r.save.inAt })
        toast(`Saved Clip ${clip.number}`)
      } catch (e) {
        toast(`Could not save the clip: ${e instanceof Error ? e.message : String(e)}`)
      }
    })()
  }, [groupId, point, set])

  const openClip = useCallback((_clip: Clip) => {
    // #7 part C: open the clip in edit mode.
  }, [])

  return { inT: marking.inT, outT: shownOut(marking), clips, markIn, markOut, openClip }
}
