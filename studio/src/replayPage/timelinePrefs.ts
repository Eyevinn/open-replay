// The timeline's window choice is remembered in this browser (localStorage), not on the API.
import { DEFAULT_WINDOW_S, WINDOW_CHOICES } from './timelineMath'

const KEY = 'open-replay.replay.timelineWindow'

/** The saved window in seconds (0 is All); the default of 10 min when none or an unknown value is saved. */
export function loadWindow(): number {
  try {
    const n = Number(localStorage.getItem(KEY))
    if (localStorage.getItem(KEY) !== null && WINDOW_CHOICES.some((c) => c.value === n)) return n
  } catch {
    // storage unavailable: the default
  }
  return DEFAULT_WINDOW_S
}

export function saveWindow(s: number): void {
  try {
    localStorage.setItem(KEY, String(s))
  } catch {
    // private mode or full storage: the choice is just not kept
  }
}
