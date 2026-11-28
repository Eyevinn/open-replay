import { useLayoutEffect, useSyncExternalStore } from 'react'

// A screen that fills the whole window (the replay page) asks the shell to drop its side menu while it is shown.
let count = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/** True while some screen has asked for the whole window. */
export const useIsFullWindow = (): boolean =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => count > 0,
  )

/** Ask for the whole window for as long as this component is mounted. */
export function useFullWindow() {
  useLayoutEffect(() => {
    count++
    emit()
    return () => {
      count--
      emit()
    }
  }, [])
}
