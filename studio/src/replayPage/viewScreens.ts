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

/** The view mode (kept in this browser) and the active screen, held by the page so that others can follow it. */
export function useViewScreens(): ViewScreens {
  const [mode, setModeState] = useState<ViewMode>(loadViewMode)
  const [wanted, setWanted] = useState<ScreenId>('pgm')
  const setMode = useCallback((m: ViewMode) => {
    setModeState(m)
    saveViewMode(m)
    if (m !== 'both') setWanted(m)
  }, [])
  return { mode, active: activeIn(mode, wanted), setMode, activate: setWanted }
}
