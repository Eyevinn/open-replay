// Tag first (#65): the mode and the draft clip, a small store of its own. The feature lives in this file,
// DraftCard.tsx and draftCard.css; the hooks into other files are marked `Tag first (#65)`.
import { useSyncExternalStore } from 'react'
import type { Ns } from '../lib/replayV3/types'

export type ClipMode = 'first' | 'after'

const MODE_KEY = 'open-replay.replay.clipMode'

/** The mode kept in this browser; Tag after when nothing valid is kept. */
export function loadMode(): ClipMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'first' ? 'first' : 'after'
  } catch {
    return 'after'
  }
}

function saveMode(m: ClipMode): void {
  try {
    localStorage.setItem(MODE_KEY, m)
  } catch {
    // private mode or full storage: the choice is just not kept
  }
}

/** A range that waits to be added: nothing is saved until Add. */
export interface Draft {
  groupId: string
  inT: Ns
  outT: Ns
  /** Wall-clock time of the In (epoch ms), for display. */
  at: number
  /** Tags and playlists (ids) picked for the clips Add saves. */
  tags: string[]
  playlistIds: string[]
  /** The cameras added so far: stream id and the name shown. */
  added: { streamId: string; label: string }[]
  /** Clears the In and Out of whoever made the draft (Discard and Done). */
  clearMarks: () => void
}

let mode: ClipMode = loadMode()
let draft: Draft | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

export const clipMode = (): ClipMode => mode
export const currentDraft = (): Draft | null => draft

export function setClipMode(m: ClipMode): void {
  if (m === mode) return
  mode = m
  saveMode(m)
  emit()
}

/** A new range on the card: tags, playlists and added cameras start empty. */
export function startDraft(d: Pick<Draft, 'groupId' | 'inT' | 'outT' | 'at' | 'clearMarks'>): void {
  draft = { ...d, tags: [], playlistIds: [], added: [] }
  emit()
}

export function updateDraft(patch: Partial<Pick<Draft, 'tags' | 'playlistIds' | 'added'>>): void {
  if (!draft) return
  draft = { ...draft, ...patch }
  emit()
}

/** Puts the range away; the added clips stay. Also clears the In and Out. */
export function discardDraft(): void {
  const d = draft
  if (!d) return
  draft = null
  emit()
  d.clearMarks()
}

/** Forgets the draft without touching the In and Out (a new Mark In starts a new range). */
export function dropDraft(): void {
  if (!draft) return
  draft = null
  emit()
}

/** Tests only: back to Tag after with no draft. */
export function resetClipDraft(): void {
  mode = loadMode()
  draft = null
  emit()
}

export const useClipMode = (): ClipMode => useSyncExternalStore(subscribe, clipMode)
export const useDraft = (): Draft | null => useSyncExternalStore(subscribe, currentDraft)
