import type { ReactNode } from 'react'
import { useSyncExternalStore } from 'react'
import { type LastPointer, panelForClick } from './placement'

// The one place that knows what is open on the replay page: a dialog or pop-up box (one layer), a toast and the
// right-click menu. `<OverlayHost />` draws it through a portal; the page's key handler reads `isShortcutBlocked`.

export interface AskOptions {
  title: string
  text?: string
  /** Show a text field. */
  input?: boolean
  /** The field's starting text. */
  value?: string
  /** The OK button's label (default "OK"). */
  ok?: string
  /** Red OK button, for actions that delete something. */
  danger?: boolean
}
export type MenuItem = '-' | { label: string; danger?: boolean; run: () => void }
export type ModalContent = ReactNode | ((api: { close: () => void }) => ReactNode)

/** The panel (viewport rect) a dialog opens on, noted when it opens. Null: centre in the window. */
export type Anchor = { left: number; top: number; width: number; height: number } | null

export type Layer =
  | { id: number; kind: 'ask'; opts: AskOptions; onOk: (value: string) => void; onCancel?: () => void; anchor: Anchor }
  | { id: number; kind: 'modal'; content: ModalContent; onClose?: () => void; anchor: Anchor }

export interface OverlayState {
  layer: Layer | null
  toast: { text: string; show: boolean }
  menu: { x: number; y: number; items: MenuItem[] } | null
}

export const TOAST_MS = 1900

const empty = (): OverlayState => ({ layer: null, toast: { text: '', show: false }, menu: null })
let state: OverlayState = empty()
const listeners = new Set<() => void>()
let nextId = 1
let toastTimer: ReturnType<typeof setTimeout> | undefined

function set(next: Partial<OverlayState>) {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
export const getOverlayState = (): OverlayState => state
export const useOverlayState = (): OverlayState => useSyncExternalStore(subscribe, getOverlayState, getOverlayState)

// --- where the last click was: every pointerdown on the page is noted in the capture phase
let lastPointer: LastPointer | null = null
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (e) => (lastPointer = { target: e.target, at: performance.now() }), true)
}
function currentAnchor(): Anchor {
  const panel = panelForClick(lastPointer, performance.now())
  if (!panel) return null
  const r = panel.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

// --- the dialog and the box: one layer, opening one replaces whatever is open in it
function replaceLayer(next: Layer | null) {
  const old = state.layer
  set({ layer: next })
  if (old && old.kind === 'modal') old.onClose?.()
}

/** Ask before something is changed or deleted, or ask for a name. `onOk` gets the trimmed text ('' without `input`). */
export function ask(opts: AskOptions, onOk: (value: string) => void, onCancel?: () => void): void {
  closeMenu()
  replaceLayer({ id: nextId++, kind: 'ask', opts, onOk, onCancel, anchor: currentAnchor() })
}

/** A pop-up box the caller fills. Closes on Esc, a backdrop click or any element with `data-close`. */
export function modal(content: ModalContent, onClose?: () => void): { close: () => void } {
  closeMenu()
  const layer: Layer = { id: nextId++, kind: 'modal', content, onClose, anchor: currentAnchor() }
  replaceLayer(layer)
  return { close: () => state.layer?.id === layer.id && replaceLayer(null) }
}

/** Closes the dialog or box (a cancel, for a dialog). */
export function cancelLayer(): void {
  const l = state.layer
  if (!l) return
  replaceLayer(null)
  if (l.kind === 'ask') l.onCancel?.()
}
/** Closes the dialog or box without running any callback of the dialog (used once it has confirmed). */
export function closeLayer(): void {
  replaceLayer(null)
}

// --- the toast
/** Shows `text` and hides it 1.9 s after the last message. */
export function toast(text: string): void {
  clearTimeout(toastTimer)
  set({ toast: { text, show: true } })
  toastTimer = setTimeout(() => set({ toast: { ...state.toast, show: false } }), TOAST_MS)
}

// --- the right-click menu
/** Opens the menu at the mouse. Use from a chip's `onContextMenu`: it also stops the browser's own menu. */
export function openContextMenu(e: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]): void {
  e.preventDefault()
  set({ menu: { x: e.clientX, y: e.clientY, items } })
}
export function closeMenu(): void {
  if (state.menu) set({ menu: null })
}

// --- the guard the page's key handler reads
/** Keys that do nothing on the page while a dialog or box is open (Esc is handled by the overlay itself). */
export const BLOCKED_KEYS: readonly string[] = [' ', 'enter', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'j', 'k', 'l', 'i', 'o', 'm']

/** True while a dialog or a pop-up box is open. The toast and the right-click menu do not count. */
export const isOverlayOpen = (): boolean => state.layer !== null
export const useOverlayOpen = (): boolean => useOverlayState().layer !== null

/**
 * For the page's key handler: true when this key must do nothing because a dialog or box is open
 * (Space, Enter, 1 to 9, J, K, L, I, O, M). Typing in the overlay's own field still works: that is the field's, not the page's.
 */
export function isShortcutBlocked(e: { key: string }): boolean {
  if (!isOverlayOpen()) return false
  return BLOCKED_KEYS.includes(e.key === 'Spacebar' ? ' ' : e.key.toLowerCase())
}

/** Tests only: close everything and clear the timer. */
export function resetOverlays(): void {
  clearTimeout(toastTimer)
  state = empty()
  listeners.forEach((l) => l())
}
