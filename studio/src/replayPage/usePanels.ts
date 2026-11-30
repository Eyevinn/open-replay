import { useCallback, useState } from 'react'
import { loadShown, PANELS, saveShown, type PanelId, type Shown } from './panelsLogic'

/** Which panels of the replay page show; kept in this browser, and all show without storage. */
export function usePanels(): { shown: Shown; toggle: (id: PanelId) => void } {
  const [shown, setShown] = useState<Shown>(loadShown)
  const toggle = useCallback((id: PanelId) => {
    if (!PANELS.includes(id)) return
    setShown((s) => {
      const next = { ...s, [id]: !s[id] }
      saveShown(next)
      return next
    })
  }, [])
  return { shown, toggle }
}
