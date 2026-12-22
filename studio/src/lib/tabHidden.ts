import { useEffect, useState } from 'react'

/** How long the tab has to be hidden before video that nobody sees or hears is closed (#265). A shorter hide does nothing. */
export const TAB_HIDDEN_CLOSE_MS = 60_000

/**
 * True once the tab has been hidden for TAB_HIDDEN_CLOSE_MS, false as soon as it is visible again. Only `visibilitychange` is
 * followed: a page that is visible but not focused (on a second screen) is not hidden.
 */
export function useTabHidden(): boolean {
  const [hidden, setHidden] = useState(false)
  useEffect(() => {
    let since: number | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    // A background tab may run its timers late (or a clock may step), so what counts is the time since the tab went hidden.
    const check = () => {
      clearTimeout(timer)
      if (document.visibilityState !== 'hidden') {
        since = null
        setHidden(false)
        return
      }
      since ??= Date.now()
      const left = since + TAB_HIDDEN_CLOSE_MS - Date.now()
      if (left > 0) timer = setTimeout(check, left)
      else setHidden(true)
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])
  return hidden
}
