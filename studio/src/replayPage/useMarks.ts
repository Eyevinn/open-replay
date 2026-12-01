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
}

/** The playhead's exact time, or the live point (live edge minus the margin) while live. Null when not known. */
export function playheadT(view: ReplayView): string | null {
  if (view.motion.live === true) {
    const edge = view.range.liveEdge ?? view.range.liveEdgeEstimate
    if (edge) return addMs(edge.t, -(view.liveMargin.ms ?? DEFAULT_LIVE_MARGIN_MS))
  }
  return view.motion.cursor?.at.t ?? null
}

/** The marks of a group, kept on the API through the store, and the commands that use them. */
export function useMarks(groupId: string, client: Pick<ReplayV3Client, 'send'>, view: ReplayView, onGoto?: (t: string) => void): MarksCtl {
  const { marks: all } = useData()
  const mine = useMemo(() => all.filter((m) => m.groupId === groupId), [all, groupId])
  const marks = useMemo(() => numberMarks(mine), [mine])
  // A second M can come before the first mark is back from the store, so the newest ones are kept here too.
  const known = useRef<{ id: string; t: string }[]>(mine)
  known.current = mine
  const viewRef = useRef(view)
  viewRef.current = view

  const send = useCallback(
    (cmd: Parameters<ReplayV3Client['send']>[0]) => Promise.resolve(client.send(cmd)).catch((e: unknown) => void toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`)),
    [client],
  )

  const gotoRef = useRef(onGoto)
  gotoRef.current = onGoto
  const goto = useCallback(
    (m: NumberedMark) => {
      gotoRef.current?.(m.t) // an open clip (#7) and a playing playlist (#10) may end here
      void send({ cmd: 'seek', to: { t: m.t }, speed: 0 })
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

  return { marks, drop, step, goto, remove: actions.deleteMark }
}
