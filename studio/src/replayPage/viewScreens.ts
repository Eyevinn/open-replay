import { useCallback, useState } from 'react'
import { loadViewMode, saveViewMode, type ViewMode } from './viewerPrefs'

/** The two screens of the viewer: PRV (preview) and PGM (program). */
export type ScreenId = 'prv' | 'pgm'

export interface ViewScreens {
  /** Which screens show. */
  mode: ViewMode
  /** The active screen: the one the controls follow (#41) and the sound and meters come from. Always a screen that shows. */
  active: ScreenId
  /** The Both / PRV / PGM switch: PRV and PGM also make that screen active; Both keeps the active one. */
  setMode: (mode: ViewMode) => void
  /** A click on a screen. */
  activate: (screen: ScreenId) => void
}

/** The screen that is active in `mode`, given the one asked for: a screen that is not shown cannot be active. */
export const activeIn = (mode: ViewMode, wanted: ScreenId): ScreenId => (mode === 'both' ? wanted : mode)

/** The view mode (kept in this browser, except in a popped-out window) and the active screen, held by the page so that others can follow it. */
export function useViewScreens({ popped = false }: { popped?: boolean } = {}): ViewScreens {
  // A popped-out window (#47) starts on PGM and neither reads nor writes the browser's saved mode: it is its own, not synced with the main window.
  const [mode, setModeState] = useState<ViewMode>(() => (popped ? 'pgm' : loadViewMode()))
  // The page opens on PRV: the operator finds the moment there, then sends it to PGM. A popped-out window is PGM's.
  const [wanted, setWanted] = useState<ScreenId>(popped ? 'pgm' : 'prv')
  const setMode = useCallback((m: ViewMode) => {
    setModeState(m)
    if (!popped) saveViewMode(m)
    if (m !== 'both') setWanted(m)
  }, [popped])
  return { mode, active: activeIn(mode, wanted), setMode, activate: setWanted }
}
