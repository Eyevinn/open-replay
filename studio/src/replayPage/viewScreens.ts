import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from './overlays/overlayStore'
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

/**
 * The active screen as the replay shares it (ADR-0025): `screen` is the shared value (null while the socket is down, then the page keeps its own
 * and writes it over REST all the same), `set` writes it, through the socket when it is open and over REST when not.
 */
export interface SharedActive {
  screen: ScreenId | null
  set: (screen: ScreenId) => Promise<unknown>
}

/**
 * The view mode (kept in this browser, except in a popped-out window) and the active screen, held by the page so that others can follow it.
 * The mode is per browser. The active screen is the replay's, shared with every other window and operator when `shared` is given; a popped-out
 * window (#47) is never given it and keeps its own: it neither reads nor writes the shared one.
 */
export function useViewScreens({ popped = false, shared }: { popped?: boolean; shared?: SharedActive } = {}): ViewScreens {
  // A popped-out window (#47) starts on PGM and neither reads nor writes the browser's saved mode: it is its own, not synced with the main window.
  const [mode, setModeState] = useState<ViewMode>(() => (popped ? 'pgm' : loadViewMode()))
  const sharedScreen = popped ? null : (shared?.screen ?? null)
  // The page opens on PRV: the operator finds the moment there, then sends it to PGM. A popped-out window is PGM's. With the shared state the replay's own value wins as soon as it is known.
  const [wanted, setWanted] = useState<ScreenId>(popped ? 'pgm' : (sharedScreen ?? 'prv'))
  useEffect(() => {
    if (sharedScreen) setWanted(sharedScreen)
  }, [sharedScreen])
  const latest = useRef({ shared, sharedScreen })
  latest.current = { shared, sharedScreen }
  const choose = useCallback(
    (s: ScreenId) => {
      setWanted(s)
      if (popped || !latest.current.shared) return
      // At once here; the replay's answer decides. A refusal puts back what the others have.
      latest.current.shared.set(s).catch((e: unknown) => {
        setWanted(latest.current.sharedScreen ?? s)
        toast(`Could not set the active screen: ${e instanceof Error ? e.message : String(e)}`)
      })
    },
    [popped],
  )
  const setMode = useCallback(
    (m: ViewMode) => {
      setModeState(m)
      if (!popped) saveViewMode(m)
      if (m !== 'both') choose(m)
    },
    [popped, choose],
  )
  return { mode, active: activeIn(mode, wanted), setMode, activate: choose }
}
