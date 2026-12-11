// The Hide menu flag (#72), shared by the panel strip (which sets it) and the Shell (which draws the rail), so a
// toggle shows at once with no reload. Same pattern as state/store.ts: a module value and useSyncExternalStore.
import { useSyncExternalStore } from 'react'
import { loadHideMenu, saveHideMenu } from './panelsLogic'

let on = loadHideMenu()
const listeners = new Set<() => void>()

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export const useHideMenu = (): boolean => useSyncExternalStore(subscribe, () => on)

export function setHideMenu(next: boolean) {
  if (next === on) return
  on = next
  saveHideMenu(next)
  listeners.forEach((l) => l())
}
export const toggleHideMenu = () => setHideMenu(!on)

/** Reads the flag from storage again: for tests, which clear storage between cases. */
export function reloadHideMenu() {
  on = loadHideMenu()
  listeners.forEach((l) => l())
}
