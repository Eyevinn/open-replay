import { useData } from '../state/store'
import { usePageKeys, type KeyEntry, type KeyMap } from './pageKeys'
import { bindingsOf, mapKey, withKey } from './shortcuts'

/**
 * Registers handlers by action id (see `shortcuts.ts`), not by key: the keys come from Settings and are read on every render, so a change
 * there works on the replay page at once. An action with no key is never reached. Pass only the actions this component can do now.
 */
export function useShortcuts(handlers: Record<string, KeyEntry | undefined>): void {
  const { settings } = useData()
  const map: KeyMap = {}
  for (const [id, entry] of Object.entries(handlers)) {
    if (!entry) continue
    for (const combo of bindingsOf(settings.shortcuts, id)) map[mapKey(combo)] = entry
  }
  usePageKeys(map)
}

/** Tooltip text with the key of the action, `Back to live (N)`, or without it when the action has none. */
export function useKeyTitle(): (text: string, id: string) => string {
  const { settings } = useData()
  return (text, id) => withKey(settings.shortcuts, text, id)
}

/** Like {@link useKeyTitle}, but `undefined` while the action has no key: for a control that has no tooltip of its own. */
export function useKeyHint(): (text: string, id: string) => string | undefined {
  const { settings } = useData()
  return (text, id) => {
    const t = withKey(settings.shortcuts, text, id)
    return t === text ? undefined : t
  }
}
