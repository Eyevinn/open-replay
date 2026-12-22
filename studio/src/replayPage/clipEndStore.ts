import { useSyncExternalStore } from 'react'
import type { EndAction } from '../model'
import { setClipEndAction } from '../lib/replaySetsApi'
import { toast } from './overlays'

// "At clip end" of the replay on the page (ADR-0025). The value is the replay set's, on the backend: `RunningReplay` binds the set and
// hands over what the replay's socket says. Here it is only held, so that every control of the page reads the same one.

let replayId: string | null = null
let value: EndAction = 'freeze'
const listeners = new Set<() => void>()

function show(next: EndAction) {
  if (next === value) return
  value = next
  listeners.forEach((l) => l())
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** `freeze`, the server's default, until the replay has said otherwise. */
export const useClipEndAction = (): EndAction => useSyncExternalStore(subscribe, () => value)

/** The page shows this replay set from now; the returned function lets it go. */
export function bindClipEnd(id: string): () => void {
  replayId = id
  show('freeze')
  return () => {
    replayId = null
    show('freeze')
  }
}

/** What the replay says the value is. */
export const clipEndSeen = (action: EndAction) => show(action)

/** Shown at once, then saved with the replay set; put back when that is refused. */
export function chooseClipEnd(action: EndAction): void {
  const before = value
  show(action)
  if (replayId === null) return
  const id = replayId
  void Promise.resolve(setClipEndAction(id, action)).catch((e: unknown) => {
    if (replayId === id && value === action) show(before)
    toast(`Could not save At clip end: ${e instanceof Error ? e.message : String(e)}`)
  })
}
