/** The speed fader's maths (#5): the scale, the magnetic steps and the ramp length. Speeds are in percent here. */
export const DETENTS = [0, 25, 50, 100, 200] as const
/** Within this many percent of the travel a step pulls the cap on. */
export const CATCH = 4
/** The cap leaves a step when the pointer is more than this far away, in percent of the travel. */
export const EXIT = 7
export const SPLIT = 0.8
export const MAXS = 200
export const RAMP_S = 0.6

/** Speed in percent to a position in percent of the travel (0 at the bottom). */
export const s2p = (v: number): number => 100 * (v <= 100 ? (v / 100) * SPLIT : SPLIT + ((v - 100) / 100) * (1 - SPLIT))
/** Position in percent of the travel to speed in percent. */
export const p2s = (p: number): number => (p / 100 <= SPLIT ? (p / 100 / SPLIT) * 100 : 100 + ((p / 100 - SPLIT) / (1 - SPLIT)) * 100)

export const clampP = (p: number): number => Math.max(0, Math.min(100, p))

export interface DragState {
  /** The step the cap is stuck to, or null. */
  stuck: number | null
}
export interface DragStep {
  value: number
  stuck: number | null
  pulse: boolean
}

/** One pointer move at `p` (percent of the travel). Shift gives any whole percent and lets go of any step. */
export function dragStep(p: number, stuck: number | null, shift: boolean): DragStep {
  const free = Math.round(p2s(clampP(p)))
  if (shift) return { value: free, stuck: null, pulse: false }
  if (stuck !== null && Math.abs(p - s2p(stuck)) <= EXIT) return { value: stuck, stuck, pulse: false }
  for (const d of DETENTS) {
    if (Math.abs(p - s2p(d)) <= CATCH) return { value: d, stuck: d, pulse: true }
  }
  return { value: free, stuck: null, pulse: false }
}

/** The step nearest to a speed, measured along the travel. */
export function nearestStep(v: number): number {
  const p = s2p(v)
  return DETENTS.reduce((best, d) => (Math.abs(s2p(d) - p) < Math.abs(s2p(best) - p) ? d : best))
}

/** The step a cap at `v` sits on, or null. */
export const stepOf = (v: number): number | null => (DETENTS as readonly number[]).includes(v) ? v : null

/** 0.6 s x min(1, |to - from| / 100 + 0.35), in ms, rounded. */
export const rampMs = (from: number, to: number): number => Math.round(RAMP_S * 1000 * Math.min(1, Math.abs(to - from) / 100 + 0.35))
