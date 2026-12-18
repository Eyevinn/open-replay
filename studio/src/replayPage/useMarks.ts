import { useCallback, useMemo, useRef } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { addMs, epochMs } from '../lib/replayV3/ns'
import type { ReplayView } from '../lib/replayV3/types'
import { actions, useData } from '../state/store'
import { hasMarkNear, numberAt, numberMarks, stepTarget, type NumberedMark } from './marksLogic'
import { toast } from './overlays'
import { DEFAULT_LIVE_MARGIN_MS } from './position'

/** What the transport and the timeline need to work with the group's marks. */
export interface MarksCtl {
  marks: NumberedMark[]
  /** Drop a mark at the playhead (at the live point while live). */
  drop: () => void
  /** Go to the previous (-1) or next (1) mark, paused. */
  step: (dir: 1 | -1) => void
  /** Go to a mark, paused. */
  goto: (mark: NumberedMark) => void
  remove: (id: string) => void
  /**
   * Delete every mark of this group at once (the Transport's Clear marks). Returns a function that puts them back (same times and names, new ids),
   * or null when there was nothing to clear. A mark the API refuses to delete stays and a toast says so.
   */
  clear: () => (() => void) | null
}

/** The playhead's exact time, or the live point (live edge minus the margin) while live. Null when not known. */
export function playheadT(view: ReplayView): string | null {
  if (view.motion.live === true) {
    const edge = view.range.liveEdge ?? view.range.liveEdgeEstimate
    if (edge) return addMs(edge.t, -(view.liveMargin.ms ?? DEFAULT_LIVE_MARGIN_MS))
  }
  return view.motion.cursor?.at.t ?? null
}

/**
 * Where going to a mark is sent when that is not where the marks are made (PGM, #204): the player that feeds the screen's program
 * (a clip player while it is on program) with its view, and the cameras' group behind the strip, which follows that player or not.
 */
export interface MarksNav {
  client: Pick<ReplayV3Client, 'send'>
  view: ReplayView
  /** The cameras' group, when `client` is not it. It gets the same seek, so the strip is at the mark whether it follows or not. */
  strip?: Pick<ReplayV3Client, 'send'>
}

/**
 * The marks of a group, kept on the API through the store, and the commands that use them. A mark is made on `client` (the group's own
 * cameras); going to one and stepping go by `nav` when given: the player that feeds the screen, so its picture moves with the strip.
 */
export function useMarks(groupId: string, client: Pick<ReplayV3Client, 'send'>, view: ReplayView, onGoto?: (t: string) => void, nav?: MarksNav): MarksCtl {
  const { marks: all } = useData()
  const mine = useMemo(() => all.filter((m) => m.groupId === groupId), [all, groupId])
  const marks = useMemo(() => numberMarks(mine), [mine])
  // A second M can come before the first mark is back from the store, so the newest ones are kept here too.
  const known = useRef<{ id: string; t: string }[]>(mine)
  known.current = mine
  const viewRef = useRef(nav?.view ?? view)
  viewRef.current = nav?.view ?? view
  const navRef = useRef(nav)
  navRef.current = nav

  const send = useCallback(
    (cmd: Parameters<ReplayV3Client['send']>[0]) => Promise.resolve(client.send(cmd)).catch((e: unknown) => void toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`)),
    [client],
  )

  const gotoRef = useRef(onGoto)
  gotoRef.current = onGoto
  const goto = useCallback(
    (m: NumberedMark) => {
      gotoRef.current?.(m.t) // an open clip (#7) and a playing playlist (#10) may end here
      const seek = { cmd: 'seek', to: { t: m.t }, speed: 0 } as const
      const n = navRef.current
      if (!n) return void send(seek)
      void Promise.resolve(n.client.send(seek)).catch((e: unknown) => void toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))
      // A group that follows the clip player refuses a seek of its own (409) and goes with the player anyway: not an error to show.
      if (n.strip && n.strip !== n.client) void Promise.resolve(n.strip.send(seek)).catch(() => undefined)
    },
    [send],
  )

  const drop = useCallback(() => {
    void (async () => {
      const r = await send({ cmd: 'mark' })
      if (!r) return
      if (!r.mark) return void toast('Could not mark: no time came back')
      const at = r.mark.at
      if (hasMarkNear(known.current, at.t)) return void toast('There is already a mark here')
      const n = numberAt(known.current, at.t)
      const id = actions.addMark({ groupId, at: epochMs(at), t: at.t })
      known.current = [...known.current, { id, t: at.t }]
      toast(`Mark ${n}`)
    })()
  }, [groupId, send])

  const step = useCallback(
    (dir: 1 | -1) => {
      if (known.current.length === 0) return void toast('No marks yet (M)')
      const t = playheadT(viewRef.current)
      const target = t ? stepTarget(numberMarks(known.current), t, dir) : null
      if (!target) return void toast('No more marks')
      goto(target)
    },
    [goto],
  )

  const mineRef = useRef(mine)
  mineRef.current = mine
  const clear = useCallback(() => {
    const gone = mineRef.current
    if (gone.length === 0) return null
    const deleted = actions.deleteMarks(gone.map((m) => m.id)).then((failed) => {
      if (failed.length > 0) toast(failed.length === gone.length ? 'Could not clear the marks' : `Could not clear ${failed.length} of ${gone.length} marks`)
      return new Set(failed)
    })
    // Undo waits for the deletes, so a mark the API refused (it stays, or comes back on the reload) is not made twice.
    return () =>
      void deleted.then((failed) => {
        for (const m of gone) if (!failed.has(m.id)) actions.addMark({ groupId: m.groupId, at: m.at, t: m.t, ...(m.name !== undefined ? { name: m.name } : {}) })
      })
  }, [])

  return { marks, drop, step, goto, remove: actions.deleteMark, clear }
}
