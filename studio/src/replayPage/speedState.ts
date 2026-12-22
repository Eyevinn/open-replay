import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from './overlays/overlayStore'

export interface SetSpeed {
  /** Where the cap is (Play from pause sets it back to 1): a factor, 1 is normal, negative after J. Studio state only. */
  speed: number
  /** Move the cap at once: no ramp, no pulse. For J / L, Back to live, Play from 0, and #8 and #10. */
  setSpeed: (factor: number) => void
}

/** The page's set speed. It goes back to 1 when Strom goes live by itself (`live` turning true). */
export function useSetSpeed(live: boolean | null): SetSpeed {
  const [speed, set] = useState(1)
  const setSpeed = useCallback((f: number) => set(f), [])
  const was = useRef(live === true)
  useEffect(() => {
    if (live === true && !was.current) set(1)
    was.current = live === true
  }, [live])
  return { speed, setSpeed }
}

type Group = 'a' | 'b'

/** The set speeds as the replay shares them (ADR-0025), by group. */
export interface SharedSpeeds {
  /** Null while the socket is down: then the page keeps its own values and rules (and writes over REST all the same). */
  values: Record<Group, number> | null
  set: (group: Group, speed: number) => Promise<unknown>
}

/**
 * The two screens' set speeds. A speed belongs to the GROUP whose player it describes, not to the role: after a Take (`onAir`, the group on PGM
 * now) the group that went to PGM brings its speed along and PRV gets the other's. Each goes back to 1 when its own group's player reaches live.
 * `live` is each role's player's `live` flag now (null: that screen has no player of its own). Without a Take `onAir` is left out and PGM is group a.
 *
 * With `shared` the values are the replay's: a change is shown at once and written, the others' changes are taken over, and the backend alone
 * puts a value back to 1. A popped-out window is not given it.
 */
export function useSetSpeeds(live: { pgm: boolean | null; prv: boolean | null }, onAir: Group = 'a', shared?: SharedSpeeds): { pgm: SetSpeed; prv: SetSpeed } {
  const sharedA = shared?.values?.a ?? null
  const sharedB = shared?.values?.b ?? null
  const [speeds, set] = useState<Record<Group, number>>({ a: sharedA ?? 1, b: sharedB ?? 1 })
  const latest = useRef(shared)
  latest.current = shared
  useEffect(() => {
    if (sharedA !== null) set((s) => ({ ...s, a: sharedA }))
  }, [sharedA])
  useEffect(() => {
    if (sharedB !== null) set((s) => ({ ...s, b: sharedB }))
  }, [sharedB])
  const other: Group = onAir === 'a' ? 'b' : 'a'
  const liveOf: Record<Group, boolean | null> = { a: null, b: null }
  liveOf[onAir] = live.pgm
  liveOf[other] = live.prv
  const was = useRef<Record<Group, boolean>>({ a: liveOf.a === true, b: liveOf.b === true })
  useEffect(() => {
    for (const g of ['a', 'b'] as const) {
      if (liveOf[g] === true && !was.current[g] && !latest.current?.values) set((s) => ({ ...s, [g]: 1 }))
      was.current[g] = liveOf[g] === true
    }
  }, [liveOf.a, liveOf.b]) // eslint-disable-line react-hooks/exhaustive-deps
  const setter = (g: Group) => (f: number) => {
    set((s) => ({ ...s, [g]: f }))
    latest.current?.set(g, f).catch((e: unknown) => {
      // Refused: show what the others have.
      const theirs = latest.current?.values?.[g]
      if (theirs !== undefined) set((s) => ({ ...s, [g]: theirs }))
      toast(`Could not set the speed: ${e instanceof Error ? e.message : String(e)}`)
    })
  }
  return { pgm: { speed: speeds[onAir], setSpeed: setter(onAir) }, prv: { speed: speeds[other], setSpeed: setter(other) } }
}
