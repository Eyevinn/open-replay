import { useSyncExternalStore } from 'react'

// The names on the Last clip card, in the order shown there: the tag chips and the playlist chips. The numbered shortcut boxes
// "Tag the last clip 1 to 9" and "Add the last clip to playlist 1 to 9" follow that order, so the card says it and Settings reads it
// (the Settings page has no replay group of its own). Empty until a Last clip card has been shown in this visit.
export interface CardNames {
  tags: string[]
  playlists: string[]
}

let names: CardNames = { tags: [], playlists: [] }
const listeners = new Set<() => void>()

export function setCardNames(next: CardNames): void {
  if (next.tags.join('\n') === names.tags.join('\n') && next.playlists.join('\n') === names.playlists.join('\n')) return
  names = next
  listeners.forEach((l) => l())
}
export const useCardNames = (): CardNames =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => names,
  )
