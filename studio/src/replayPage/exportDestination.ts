import { useEffect, useSyncExternalStore } from 'react'
import { libraryApi, type StorageConnection } from '../lib/libraryApi'

/**
 * Where an export goes (#232): local disk (the browser downloads the file) or one of the storage connections. The choice is shown only when at
 * least one connection exists. It is kept here, so the Playlist tab and the Clips tab share it, and it falls back to local disk when the chosen
 * connection is gone.
 */
export const LOCAL = 'local'

interface State {
  connections: StorageConnection[]
  /** The id of the chosen connection, or `local`. */
  choice: string
}
let state: State = { connections: [], choice: LOCAL }
const listeners = new Set<() => void>()
const set = (s: Partial<State>) => {
  state = { ...state, ...s }
  listeners.forEach((l) => l())
}

/** Read the connections from the API. A failed read keeps what is known (local disk is always there). */
export async function loadDestinations(): Promise<void> {
  try {
    const connections = await libraryApi.storageConnections()
    set({ connections, choice: connections.some((c) => c.id === state.choice) ? state.choice : LOCAL })
  } catch {
    /* keep the list as it is */
  }
}

/** The destination to send with an export: undefined for local disk. */
export const chosenDestination = (): string | undefined => (state.choice === LOCAL ? undefined : state.choice)

export function useDestinations(): State & { choose: (id: string) => void } {
  const s = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => state,
  )
  useEffect(() => void loadDestinations(), [])
  return { ...s, choose: (id) => set({ choice: id }) }
}

/** For tests: forget everything. */
export function resetDestinations(): void {
  state = { connections: [], choice: LOCAL }
  listeners.forEach((l) => l())
}
