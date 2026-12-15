import { useCallback, useEffect, useState } from 'react'

/** How long an armed Delete button waits for its second click. */
export const ARM_MS = 3000

/**
 * The two-click delete of a list row (Clips, Playlist): the first click on a row's bin arms it, the second runs the
 * deletion. One row is armed at a time. It disarms after `ARM_MS`, on a mouse press anywhere but on the armed button
 * (a button with `data-a="del"` and the class `armed`), and when the caller calls `disarm` (Esc is the caller's, through
 * `usePageKeys`). `press(id, confirm)` arms `id`, or disarms and calls `confirm` when `id` is already armed.
 */
export function useArmedDelete() {
  const [armed, setArmed] = useState<string | null>(null)
  useEffect(() => {
    if (armed === null) return
    const t = setTimeout(() => setArmed(null), ARM_MS)
    const away = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('[data-a="del"].armed')) setArmed(null)
    }
    document.addEventListener('mousedown', away)
    return () => {
      clearTimeout(t)
      document.removeEventListener('mousedown', away)
    }
  }, [armed])
  const disarm = useCallback(() => setArmed(null), [])
  const press = (id: string, confirm: () => void) => {
    if (armed !== id) return setArmed(id)
    setArmed(null)
    confirm()
  }
  return { armed, disarm, press }
}
