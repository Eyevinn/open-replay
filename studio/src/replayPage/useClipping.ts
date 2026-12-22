import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cutToProgram } from '../lib/replayApi'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { epochMs } from '../lib/replayV3/ns'
import type { SharedInPoint } from '../lib/replayShared/state'
import type { Command, Ns, ReplayView } from '../lib/replayV3/types'
import type { Clip } from '../model'
import { actions, useData } from '../state/store'
import { markOutAt, NO_MARKING, outsideClip, shownOut, trimRefusal, withIn, type Marking } from './clipsLogic'
import { toast } from './overlays'
import { outAfter } from './outputLogic'
import { useOutputSettings } from './useOutputSettings'

/** What the transport and the timeline need for Mark In, Mark Out and the group's clips. */
export interface ClippingCtl {
  /** The pending In (null when none) and the remembered Out, as the flags show them. */
  inT: string | null
  outT: string | null
  /** The group's saved clips, drawn as bars above the timeline. */
  clips: Clip[]
  markIn: () => void
  markOut: () => void
  /** The clip open in edit mode (#7 part C), or null. Kept current as it is trimmed. */
  open: Clip | null
  /** Opens a clip in edit mode, cued on In. Shared: the clip bar, #8's Cue and #9's Clips call it. */
  openClip: (clip: Clip) => Promise<void>
  /** Takes a clip as open without sending anything: it was put on the player by the API (a clip on PRV, #42). */
  adopt?: (clip: Clip) => void
  /** Drops the open clip without sending anything: the clip is not on this screen's player any more (it went to the other screen on a Take). */
  forget?: () => void
  /** × and Esc: pause on the current frame, `uncue`, and close. Esc also toasts `Left the clip`. */
  closeClip: (how: 'x' | 'esc') => void
  /** Any other way out (Back to live, a mark far from the clip, ...): close and `uncue`, no `pause`. */
  leave: () => void
  /** Going to `t` (a mark): leaves the clip when `t` is more than 2 s outside it. */
  gotoMark: (t: Ns) => void
  /** A handle was let go at `t`: save the trim, re-cue, then seek to `t`. */
  trim: (h: 'in' | 'out', t: Ns) => void
  /** Before Play in edit mode: re-cues (and seeks back to `playheadT`) when Strom no longer holds the cue. */
  preparePlay: (playheadT: Ns | null) => Promise<void>
}

/** What `useClipping` needs from its page beyond the replay client. All optional. */
export interface ClippingOptions {
  /** Strom's state: playing forward into live ends the edit, and Play needs to know whether the cue is still held. */
  view?: ReplayView
  /** The camera switch: where a clip's camera is among the sources, which is on program, and what to tell the page. */
  camera?: { indexOf: (streamId: string) => number | null; program: number | null; onProgram?: (index: number) => void }
  /** Stops a playing playlist (#10). No playlist exists yet. */
  stopPlaylist?: () => void
  /** A clip was saved by Mark Out: #8's card switches to it and flashes. */
  onSaved?: (clip: Clip) => void
  /** Shares the In point with the replay's other clients. Without it the In is this page's alone. */
  sharedIn?: SharedIn
}

/**
 * The replay's waiting In point (ADR-0025). `value` is what the replay holds (null: none), or undefined while the socket is down, when the
 * page's own marking stands in for it. `set` shares a new In with every client.
 */
export interface SharedIn {
  value: SharedInPoint | null | undefined
  set: (point: SharedInPoint) => Promise<unknown>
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
export function useClipping(groupId: string, client: Pick<ReplayV3Client, 'send'>, streamId: () => string | null, options: ClippingOptions = {}): ClippingCtl {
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
  // The In follows the replay's: taken when it changes there, or when the socket comes (back) up. An Out set without an In stays this page's.
  const held = options.sharedIn?.value
  useEffect(() => {
    if (held === undefined) return
    if (held) set(withIn(now.current, held.t, held.at))
    else if (now.current.inT !== null) set(NO_MARKING)
  }, [held === undefined, held?.t, held?.at, set]) // eslint-disable-line react-hooks/exhaustive-deps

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

  const [openId, setOpenId] = useState<string | null>(null)
  const open = useMemo(() => (openId ? (clips.find((c) => c.id === openId) ?? null) : null), [openId, clips])
  const openRef = useRef<Clip | null>(null)
  openRef.current = open
  const opts = useRef(options)
  opts.current = options
  // Seconds after and the end action (#11) for the cue; read when it is sent, so the newest values go.
  const out = useOutputSettings(options.view?.grid.outputFrameNs)
  const outRef = useRef(out)
  outRef.current = out

  const send = useCallback(
    async (cmd: Command) => {
      try {
        await client.send(cmd)
      } catch (e) {
        toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`)
      }
    },
    [client],
  )
  /** `cue` the clip's In to Out plus the seconds after (with its id, which the replay shares), then `seek` to `at` when given (a cue parks on In). */
  const cue = useCallback(
    async (clipId: string, inT: Ns, outT: Ns, at?: Ns) => {
      await send({ cmd: 'cue', in: { t: inT }, out: { t: outAfter(outT, outRef.current.frames, outRef.current.frameNs) }, end_action: outRef.current.endAction, clipId })
      await send({ cmd: 'seek', to: { t: at ?? inT }, speed: 0 })
    },
    [send],
  )

  const openClip = useCallback(
    async (clip: Clip) => {
      openRef.current = clip
      setOpenId(clip.id)
      opts.current.stopPlaylist?.()
      const cam = opts.current.camera
      const index = cam?.indexOf(clip.streamId) ?? null
      if (cam && index !== null && index !== cam.program) {
        try {
          await cutToProgram(groupId, index) // straight to program: whatever PRV shows stays
          cam.onProgram?.(index)
        } catch (e) {
          toast(`Could not switch camera: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      await cue(clip.id, clip.inT, clip.outT)
    },
    [cue, groupId],
  )

  const adopt = useCallback((clip: Clip) => {
    openRef.current = clip
    setOpenId(clip.id)
  }, [])

  const forget = useCallback(() => {
    openRef.current = null
    setOpenId(null)
  }, [])

  const leave = useCallback(() => {
    if (!openRef.current) return
    openRef.current = null
    setOpenId(null)
    void send({ cmd: 'uncue' })
  }, [send])

  const closeClip = useCallback(
    (how: 'x' | 'esc') => {
      if (!openRef.current) return
      openRef.current = null
      setOpenId(null)
      void (async () => {
        await send({ cmd: 'pause' })
        await send({ cmd: 'uncue' })
      })()
      if (how === 'esc') toast('Left the clip')
    },
    [send],
  )

  const gotoMark = useCallback(
    (t: Ns) => {
      opts.current.stopPlaylist?.()
      const c = openRef.current
      if (c && outsideClip(t, c)) leave()
    },
    [leave],
  )

  const trim = useCallback(
    (h: 'in' | 'out', t: Ns) => {
      const c = openRef.current
      if (!c) return
      const next = h === 'in' ? { inT: t, outT: c.outT } : { inT: c.inT, outT: t }
      actions.updateClip(c.id, h === 'in' ? { inT: t } : { outT: t })
      void cue(c.id, next.inT, next.outT, t)
    },
    [cue],
  )

  const preparePlay = useCallback(
    async (playheadT: Ns | null) => {
      const c = openRef.current
      const view = opts.current.view
      if (!c || !view) return
      // Play at or after Out (the freeze after it too) starts again from In.
      const atOut = playheadT !== null && BigInt(playheadT) >= BigInt(c.outT)
      const target = atOut ? c.inT : (playheadT ?? c.inT)
      if (view.motion.cue === null) await cue(c.id, c.inT, c.outT, target)
      else if (atOut) await send({ cmd: 'seek', to: { t: c.inT }, speed: 0 })
    },
    [cue, send],
  )

  // Playing forward into live ends the edit. Only a change to live while open counts: opening from live starts live.
  const live = options.view?.motion.live ?? null
  const wasLive = useRef(live)
  useEffect(() => {
    if (wasLive.current === false && live === true) leave()
    wasLive.current = live
  }, [live, leave])

  /** Mark In / Mark Out while a clip is open trim it: no new clip, and the marking is left as it was. */
  const trimTo = useCallback(
    (h: 'in' | 'out', t: Ns) => {
      const c = openRef.current!
      const refused = trimRefusal(h, t, c)
      if (refused) return void toast(refused)
      trim(h, t)
      toast(`${c.name}: ${h === 'in' ? 'In' : 'Out'} moved`)
    },
    [trim],
  )

  /** The share of the last In, waited for before a clip is saved: a save that overtook it would leave the In waiting. */
  const sharing = useRef<Promise<unknown>>(undefined)

  const markIn = useCallback(() => {
    void (async () => {
      const at = await point()
      if (!at) return
      if (openRef.current) return trimTo('in', at.t)
      const inAt = epochMs(at)
      set(withIn(now.current, at.t, inAt))
      sharing.current = opts.current.sharedIn?.set({ t: at.t, at: inAt }).catch((e: unknown) => toast(`Could not share the In: ${e instanceof Error ? e.message : String(e)}`))
    })()
  }, [point, set, trimTo])

  const markOut = useCallback(() => {
    void (async () => {
      const at = await point()
      if (!at) return
      if (openRef.current) return trimTo('out', at.t)
      const r = markOutAt(now.current, at.t)
      if (!('save' in r)) {
        set(r.marking)
        return void toast('Set Mark In first')
      }
      const sid = streamRef.current()
      if (!sid) return void toast('Could not save the clip: no camera is selected')
      set(NO_MARKING) // cleared at once, so the next In can be set while the server answers
      try {
        await sharing.current
        const clip = await saveClip({ groupId, streamId: sid, inT: r.save.inT, outT: r.save.outT, at: r.save.inAt })
        opts.current.onSaved?.(clip)
        toast(`Saved Clip ${clip.number}`)
      } catch (e) {
        // The replay still holds a shared In (no clip used it up): show it here again, unless a new one was set meanwhile.
        if (opts.current.sharedIn && now.current.inT === null) set(withIn(now.current, r.save.inT, r.save.inAt))
        toast(`Could not save the clip: ${e instanceof Error ? e.message : String(e)}`)
      }
    })()
  }, [groupId, point, set, trimTo])

  return { inT: marking.inT, outT: shownOut(marking), clips, markIn, markOut, open, openClip, adopt, forget, closeClip, leave, gotoMark, trim, preparePlay }
}
