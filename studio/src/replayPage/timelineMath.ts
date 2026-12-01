// The timeline's window maths (#4, from barWin() in docs/design/openreplaymock.html). Pure: all times are
// milliseconds from the start of the recording (0), so the maths never sees a nanosecond string.

/** The window lengths of the menu, in seconds; 0 is All. */
export const WINDOW_CHOICES = [
  { value: 120, label: '2 min' },
  { value: 600, label: '10 min' },
  { value: 1800, label: '30 min' },
  { value: 0, label: 'All' },
] as const
export const DEFAULT_WINDOW_S = 600

/** An open clip in edit mode (#7): its In and Out, and where its playing ends (Out plus Seconds after, #11). */
export interface ClipWindow {
  inMs: number
  outMs: number
  endMs: number
}

export interface WinInput {
  /** The live point: the live edge minus the live margin. */
  liveMs: number
  /** The playhead. */
  tMs: number
  /** The menu choice in seconds; 0 is All. */
  winS: number
  /** A clip open in edit mode (#7). Unset until #7 exists. */
  clip?: ClipWindow | null
  /** A playlist entry is playing (#10). Unset until #10 exists. */
  entry?: ClipWindow | null
}

/** The window [a, b] the bar shows. */
export function barWin({ liveMs, tMs, winS, clip = null, entry = null }: WinInput): [number, number] {
  if (clip) return [Math.max(0, clip.inMs - 3000), Math.min(liveMs, Math.max(clip.outMs + 3000, clip.endMs + 500))]
  if (entry) return [entry.inMs, Math.min(liveMs, Math.max(entry.outMs, entry.endMs))]
  const w = winS * 1000
  if (!w || w >= liveMs) return [0, liveMs]
  let a = liveMs - w
  if (tMs < a + w * 0.05) a = Math.max(0, tMs - w * 0.1) // the playhead left the window: it follows, 10 % in
  return [a, Math.min(liveMs, a + w)]
}

/** The playhead's place on the bar in percent, clamped to 0..100, three decimals. */
export function percentOf(tMs: number, [a, b]: [number, number]): number {
  if (!(b > a)) return 0
  return Math.round(Math.max(0, Math.min(100, ((tMs - a) / (b - a)) * 100)) * 1000) / 1000
}

/** The time at a pointer position: linear over the bar's width, clamped to the ends. */
export function timeAt(x: number, left: number, width: number, [a, b]: [number, number]): number {
  if (!(width > 0)) return a
  return a + (b - a) * Math.max(0, Math.min(1, (x - left) / width))
}

/** HH:MM:SS (UTC, the clock of the timecode on the video) of `ms` after a start whose UTC text is `startUtc`; `--:--:--` when unknown. */
export function clockAt(startUtc: string | null | undefined, ms: number): string {
  const base = startUtc ? Date.parse(startUtc) : NaN
  if (Number.isNaN(base)) return '--:--:--'
  const d = new Date(base + Math.floor(ms / 1000) * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
}

/** In and Out flags closer than this (percent of the timeline) would cover each other. */
export const CLOSE_FLAGS_PCT = 6

/** Where the flags sit against their lines: centred, or (close together) IN left of its line and OUT right of its line. */
export function flagSides(inPct: number, outPct: number): { in: 'centre' | 'left'; out: 'centre' | 'right' } {
  return Math.abs(outPct - inPct) < CLOSE_FLAGS_PCT ? { in: 'left', out: 'right' } : { in: 'centre', out: 'centre' }
}
