import { useCallback, useState } from 'react'
import type { Screen, SharedRun } from '../lib/replayShared/state'

/**
 * The screen whose playlist run the page shows (ADR-0025): the selected one, or the other one while only that one has a run. It stays there when the
 * run ends, so that the end and a failure are read too, until another screen is selected or `reset` is called (this page started a run of its own).
 */
export function useRunScreen(selected: Screen, runs: Record<Screen, SharedRun | null>): { screen: Screen; reset: () => void } {
  const [last, setLast] = useState({ selected, screen: selected })
  const other: Screen = selected === 'pgm' ? 'prv' : 'pgm'
  const screen = runs[selected] ? selected : runs[other] ? other : last.selected === selected ? last.screen : selected
  if (screen !== last.screen || selected !== last.selected) setLast({ selected, screen })
  const reset = useCallback(() => setLast((l) => ({ selected: l.selected, screen: l.selected })), [])
  return { screen, reset }
}
