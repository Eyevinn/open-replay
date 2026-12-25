import { useSyncExternalStore } from 'react'

/**
 * Whether the sign-in has run out (#325): the API refused the last request that said anything about it. `api` sets it on a 401 (and on a sign-in
 * redirect it cannot follow) and clears it on the next successful reply. A network fault or a server error says nothing and leaves it as it was.
 */
let signedOut = false
const listeners = new Set<() => void>()

export function setSignedOut(value: boolean): void {
  if (value === signedOut) return
  signedOut = value
  listeners.forEach((l) => l())
}

export const isSignedOut = (): boolean => signedOut

export const useSignedOut = (): boolean =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    isSignedOut,
  )
