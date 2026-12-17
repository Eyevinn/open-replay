import { useEffect, useRef } from 'react'
import { isOverlayOpen, isShortcutBlocked } from './overlays'
import { codeOf, comboOf, mapKey } from './shortcuts'

/**
 * The replay page's one keyboard handler. There is a single `keydown`, `keyup` and `blur` listener on the window; a
 * component that owns some keys passes a map to `usePageKeys` and the listeners call it. #4 adds the transport keys
 * (Space, J K L, arrows, I O M ...) and #6 the keys 1 to 9 the same way, each in its own component: no new listener,
 * no edit here.
 *
 * Before any map is asked, a keydown is dropped when it comes from a text field (a text-like INPUT, SELECT, TEXTAREA
 * or editable element; a range slider or a checkbox is not one), when Ctrl, Meta or Alt is held (Shift is allowed:
 * Shift+Space is a key of its own), or while a dialog or box is open: `isShortcutBlocked` for the keys it lists, and
 * Esc, which the open overlay closes itself.
 *
 * A map's key is `KeyboardEvent.key` in lower case: `escape`, ` ` (Space), `j`, `1`, `arrowleft`. Its value is a
 * handler (keydown) or `{ down?, up? }`. A handler gets the event (check `e.shiftKey`, `e.repeat`). The key's default
 * action is cancelled after a keydown handler runs, unless it returns `false`: then the browser's default happens.
 * Either way the search stops at the first map that names the key (the one registered last, i.e. mounted last); a
 * `false` does not fall through to a lower map.
 *
 * A map key `code:BracketLeft` names the physical key (`KeyboardEvent.code`) instead of the character, so it works
 * on any layout (the Swedish Å and ¨ keys are BracketLeft and BracketRight). It is looked up before the character, and
 * it takes a keydown handler only (no `up`).
 *
 * A map key `combo:Alt+Digit1` (see `shortcuts.ts`) names a key together with its exact modifiers, by physical key. These are the
 * operator's bindings (`useShortcuts`); they are looked up first and are the only keys that may carry Ctrl, Cmd or Alt. A combo
 * handler may have an `up` too: it is kept by the physical key and runs when that key is let go, whatever modifiers are held then.
 *
 * `up` is for keys that mean something while held (K plus J or L): it runs on the key's keyup, whatever has focus by
 * then, and also when the window loses focus while the key is down (`blur`; the handler gets the blur event, not a
 * KeyboardEvent), so a key can never stay "held". Auto-repeat keydowns do not register the key again.
 */
export type KeyHandler = (e: KeyboardEvent) => void | false
export type ReleaseHandler = (e: KeyboardEvent | FocusEvent) => void
export type KeyEntry = KeyHandler | { down?: KeyHandler; up?: ReleaseHandler }
export type KeyMap = Record<string, KeyEntry>

const maps: { current: KeyMap }[] = []

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'number', 'email', 'password', 'url', 'tel'])

const isTextTarget = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null
  if (!el || typeof el.closest !== 'function') return false
  const field = el.closest('input,select,textarea,[contenteditable=""],[contenteditable="true"]')
  if (!field) return false
  return field.tagName === 'INPUT' ? TEXT_INPUT_TYPES.has((field as HTMLInputElement).type) : true // no type is 'text'
}

/** The key a map is looked up by. */
export const keyName = (e: { key: string }): string => (e.key === 'Spacebar' ? ' ' : e.key.toLowerCase())

const held = new Map<string, ReleaseHandler>() // by key name, or `code:` plus the physical key for a combo // keys that are down, with the `up` to run when they are let go

/** The plain key a physical key stands for, as the dialog's list of kept keys names it (`Digit1` is `1`, `KeyJ` is `j`). */
const baseKey = (code: string): string => (/^Digit\d$/.test(code) ? code.slice(5) : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : code === 'Space' ? ' ' : code.toLowerCase())

const entryOf = (key: string): KeyEntry | undefined => {
  for (let i = maps.length - 1; i >= 0; i--) {
    const h = maps[i]?.current[key]
    if (h) return h
  }
  return undefined
}

/** Exported for tests: runs one keydown through the guards and the registered maps. */
export function handlePageKey(e: KeyboardEvent): void {
  if (isTextTarget(e.target)) return
  const combo = comboOf(e)
  const bound = combo ? entryOf(mapKey(combo)) : undefined
  if (bound) {
    // a bound key does nothing under a dialog when the key is one the dialog keeps (Space, Enter, 1 to 9, J, K, L, I, O, M)
    if (isOverlayOpen() && isShortcutBlocked({ key: baseKey(codeOf(e)) })) return
    const { down, up } = typeof bound === 'function' ? { down: bound, up: undefined } : bound
    const heldKey = `code:${codeOf(e)}`
    if (up && !held.has(heldKey)) held.set(heldKey, up)
    if (!down || down(e) !== false) e.preventDefault()
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return
  const key = keyName(e)
  if (isShortcutBlocked(e) || (key === 'escape' && isOverlayOpen())) return
  const byCode = e.code ? entryOf(`code:${e.code}`) : undefined
  const entry = byCode ?? entryOf(key)
  if (!entry) return
  const { down, up } = typeof entry === 'function' ? { down: entry, up: undefined } : entry
  if (up && !byCode && !held.has(key)) held.set(key, up)
  if (!down || down(e) !== false) e.preventDefault()
}

/** Exported for tests: a key was let go. Runs its `up` if its keydown was taken, even from a field or under a dialog. */
export function handlePageKeyUp(e: KeyboardEvent): void {
  const key = [keyName(e), `code:${codeOf(e)}`].find((k) => held.has(k))
  const up = key ? held.get(key) : undefined
  if (!key || !up) return
  held.delete(key)
  up(e)
}

/** Exported for tests: the window lost focus, so no key is down any more. */
export function handlePageBlur(e: FocusEvent): void {
  const ups = [...held.values()]
  held.clear()
  ups.forEach((up) => up(e))
}

/** Gives the page's key handler these keys while the component is mounted. The map may change on every render. */
export function usePageKeys(map: KeyMap): void {
  const ref = useRef<KeyMap>(map)
  ref.current = map
  useEffect(() => {
    if (maps.length === 0) {
      window.addEventListener('keydown', handlePageKey)
      window.addEventListener('keyup', handlePageKeyUp)
      window.addEventListener('blur', handlePageBlur)
    }
    maps.push(ref)
    return () => {
      maps.splice(maps.indexOf(ref), 1)
      if (maps.length === 0) {
        window.removeEventListener('keydown', handlePageKey)
        window.removeEventListener('keyup', handlePageKeyUp)
        window.removeEventListener('blur', handlePageBlur)
        held.clear()
      }
    }
  }, [])
}
