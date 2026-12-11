import { useCallback, useState } from 'react'
import { toggleHideMenu, useHideMenu } from './hideMenu'
import { loadMarksOn, loadShown, PANELS, saveMarksOn, saveShown, type PanelId, type Shown } from './panelsLogic'

/** Which panels of the replay page show; kept in this browser, and all show without storage. The Marks tab (#64) is off without storage. */
export function usePanels(): { shown: Shown; toggle: (id: PanelId) => void; marksOn: boolean; toggleMarks: () => void; hideMenu: boolean; toggleHideMenu: () => void } {
  const [shown, setShown] = useState<Shown>(loadShown)
  const [marksOn, setMarksOn] = useState<boolean>(loadMarksOn)
  const toggle = useCallback((id: PanelId) => {
    if (!PANELS.includes(id)) return
    setShown((s) => {
      const next = { ...s, [id]: !s[id] }
      saveShown(next)
      return next
    })
  }, [])
  const toggleMarks = useCallback(() => {
    setMarksOn((on) => {
      saveMarksOn(!on)
      return !on
    })
  }, [])
  const hideMenu = useHideMenu()
  return { shown, toggle, marksOn, toggleMarks, hideMenu, toggleHideMenu }
}
