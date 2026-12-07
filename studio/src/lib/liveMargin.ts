/**
 * The live margin the operator chose in Settings (ms), kept here so that starting a replay can send it without reaching into the store:
 * the store sets it whenever the settings change. Absent: the backend's default applies.
 */
let chosen: number | undefined

export const setChosenLiveMargin = (ms: number | undefined): void => {
  chosen = ms
}
export const chosenLiveMargin = (): number | undefined => chosen

/** Settings accepts whole milliseconds in the range the backend takes. */
export const LIVE_MARGIN_MIN_MS = 0
export const LIVE_MARGIN_MAX_MS = 10_000

/** What was typed as a margin: whole ms in range, or `null` when it is not. */
export function parseLiveMargin(text: string): number | null {
  const t = text.trim()
  if (!/^\d+$/.test(t)) return null
  const n = Number(t)
  return n >= LIVE_MARGIN_MIN_MS && n <= LIVE_MARGIN_MAX_MS ? n : null
}
