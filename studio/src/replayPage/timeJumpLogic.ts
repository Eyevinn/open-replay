/** The pure parts of the playhead time field (#88): the typed digits as text, and the typed time as ms from the start. */

const DAY_MS = 86_400_000

/** The digits of `raw` only, at most six (HHMMSS). */
export const onlyDigits = (raw: string): string => raw.replace(/\D/g, '').slice(0, 6)

/** `digits` as HH:MM:SS text with the colons put in as you type: 1135 is `11:35`, 1 is `1`. */
export function typedText(digits: string): string {
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6)].filter((p) => p !== '').join(':')
}

/** What is typed (white) and what is still a grey zero placeholder: 1135 is `11:35` and `:00`. */
export function maskParts(digits: string): { typed: string; rest: string } {
  const typed = typedText(digits)
  const full = typedText(digits.padEnd(6, '0'))
  return { typed, rest: full.slice(typed.length) }
}

/** The time of day the digits mean, in seconds, or null when it is not a time (hour above 23, minutes or seconds above 59). */
export function secondOfDay(digits: string): number | null {
  const d = digits.padEnd(6, '0')
  const h = Number(d.slice(0, 2))
  const m = Number(d.slice(2, 4))
  const s = Number(d.slice(4, 6))
  return h > 23 || m > 59 || s > 59 ? null : h * 3600 + m * 60 + s
}

/**
 * Where the typed time is, in ms from the start of the recording: the latest moment at or before the live point that
 * has that UTC time of day (so a recording across midnight picks the right day). null when the digits are not a time,
 * or that moment is before the recording started ("Not recorded").
 */
export function jumpTarget(digits: string, startUtc: string | null | undefined, liveMs: number): number | null {
  const tod = secondOfDay(digits)
  const base = startUtc ? Date.parse(startUtc) : NaN
  if (tod === null || Number.isNaN(base)) return null
  const live = base + liveMs
  let at = Math.floor(live / DAY_MS) * DAY_MS + tod * 1000
  if (at > live) at -= DAY_MS
  return at < base ? null : at - base
}
