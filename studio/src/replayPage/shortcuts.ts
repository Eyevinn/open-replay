// The replay page's keyboard shortcuts (#193): the one list of actions with their default keys, how a key is written
// down (a "combo"), the rules that refuse a key and the pure functions the Shortcuts tab uses to change the bindings.
// No React here; `useShortcuts.ts` connects it to the page's key handler.

/** A key as stored: modifiers in the fixed order `Ctrl+Alt+Shift+Meta+`, then `KeyboardEvent.code` (`Alt+Digit1`, `KeyN`, `Shift+ArrowLeft`). */
export type Combo = string

export type Pattern = 'plain' | 'shift' | 'alt' | 'none'
export type RowId = 'camera' | 'tag' | 'playlist' | 'length' | 'speed'

export interface ShortcutAction {
  id: string
  name: string
  group: string
  /** The keys it has until the operator changes it. Several is allowed (Back to live); a new key replaces them all. */
  defaults: Combo[]
}

export interface NumberedRow {
  id: RowId
  title: string
  count: number
  /** Cameras use 1 to 9 today, so only they offer the plain pattern and start on it. */
  start: Pattern
}

export const ROWS: readonly NumberedRow[] = [
  { id: 'camera', title: 'Cameras', count: 9, start: 'plain' },
  { id: 'tag', title: 'Tag the last clip', count: 9, start: 'none' },
  { id: 'playlist', title: 'Add the last clip to a playlist', count: 9, start: 'none' },
  { id: 'length', title: 'Replay and clip length', count: 4, start: 'none' },
  { id: 'speed', title: 'Speed', count: 4, start: 'none' },
]

/** The four speed presets, in percent. 75 is not one of the fader's stops: it sets 0.75 directly. */
export const SPEED_PRESETS: readonly number[] = [25, 50, 75, 100]

export const rowOf = (id: string): RowId | null => {
  const r = ROWS.find((x) => id.startsWith(`${x.id}.`))
  return r ? r.id : null
}
export const numberedId = (row: RowId, n: number): string => `${row}.${n}`

const single = (id: string, name: string, group: string, ...defaults: Combo[]): ShortcutAction => ({ id, name, group, defaults })

const numbered = (row: RowId, group: string, name: (n: number) => string): ShortcutAction[] => {
  const r = ROWS.find((x) => x.id === row)!
  return Array.from({ length: r.count }, (_, i) => single(numberedId(row, i + 1), name(i + 1), group))
}

/** Every action that can have a key. Esc is not here: it always closes what is open. */
export const ACTIONS: readonly ShortcutAction[] = [
  single('play', 'Play / pause', 'Transport', 'Space'),
  single('live', 'Back to live', 'Transport', 'KeyN', 'Shift+Space'),
  single('jogBack', 'Jog back', 'Transport', 'KeyJ'),
  single('jogStop', 'Jog stop', 'Transport', 'KeyK'),
  single('jogFwd', 'Jog forward', 'Transport', 'KeyL'),
  single('stepBack', 'Step back one frame', 'Transport', 'ArrowLeft'),
  single('stepFwd', 'Step forward one frame', 'Transport', 'ArrowRight'),
  single('jumpBack10', 'Jump back 10 s', 'Transport', 'Shift+ArrowLeft'),
  single('jumpFwd10', 'Jump forward 10 s', 'Transport', 'Shift+ArrowRight'),
  single('jumpBack1', 'Jump back 1 s', 'Transport'),
  single('jumpFwd1', 'Jump forward 1 s', 'Transport'),
  single('markIn', 'Mark in', 'Marks and clips', 'KeyI'),
  single('markOut', 'Mark out', 'Marks and clips', 'KeyO'),
  single('dropMark', 'Drop a mark', 'Marks and clips', 'KeyM'),
  single('prevMark', 'Previous mark', 'Marks and clips', 'BracketLeft'),
  single('nextMark', 'Next mark', 'Marks and clips', 'BracketRight'),
  single('replay', 'Replay', 'Marks and clips'),
  single('clip', 'Clip', 'Marks and clips'),
  single('cueClip', 'Cue the selected clip', 'Marks and clips'),
  single('take', 'Take (swap PRV and PGM)', 'Screens', 'KeyT'),
  single('showPrv', 'Show PRV', 'Screens'),
  single('showPgm', 'Show PGM', 'Screens'),
  single('dsk1', 'DSK 1 on / off', 'Graphics'),
  single('dsk2', 'DSK 2 on / off', 'Graphics'),
  ...numbered('camera', 'Cameras', (n) => `Camera ${n}`),
  ...numbered('speed', 'Speed', (n) => `Speed ${SPEED_PRESETS[n - 1]} %`),
  single('speedDown', 'Speed down one step', 'Speed'),
  single('speedUp', 'Speed up one step', 'Speed'),
  single('cuePlaylist', 'Cue playlist', 'Playlist'),
  single('playPlaylist', 'Play playlist', 'Playlist'),
  single('stopPlaylist', 'Stop playlist', 'Playlist'),
  single('exportPlaylist', 'Export playlist', 'Playlist'),
  ...numbered('playlist', 'Playlist', (n) => `Add the last clip to playlist ${n}`),
  ...numbered('tag', 'Tags', (n) => `Tag the last clip ${n}`),
  ...numbered('length', 'Marks and clips', (n) => `Length ${n}`),
]

const BY_ID = new Map(ACTIONS.map((a) => [a.id, a]))
export const actionById = (id: string): ShortcutAction | undefined => BY_ID.get(id)

/** What Settings keeps: a pattern per numbered row and keys of single boxes and actions (`[]` is cleared). Absent: all defaults. */
export interface ShortcutPrefs {
  patterns?: Partial<Record<RowId, Pattern>>
  keys?: Record<string, Combo[]>
}

// --- writing a key down

const isMac = (): boolean => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')
/** The name of the Alt key on this computer. */
export const altName = (): string => (isMac() ? 'Option' : 'Alt')
const metaName = (): string => (isMac() ? 'Cmd' : 'Win')

const ARROWS: Record<string, string> = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' }
const KEY_TO_CODE: Record<string, string> = { ' ': 'Space', Spacebar: 'Space', '[': 'BracketLeft', ']': 'BracketRight', ',': 'Comma', '.': 'Period', '/': 'Slash', '-': 'Minus', '=': 'Equal' }

/**
 * The physical key of an event. A letter is read from `key` (as before, so a Dvorak or Swedish layout keeps its letters), everything
 * else from `code`: with Shift or Option held `key` is another character (`!`, `¡`), `code` stays `Digit1`. A test event with only
 * `key` is read from it.
 */
export function codeOf(e: { key: string; code?: string }): string {
  if (/^[a-z]$/i.test(e.key)) return `Key${e.key.toUpperCase()}`
  // The numpad is the same key as its main-keyboard twin: digits (NumLock on), arrows, Enter, Home and the like (NumLock off).
  if (e.code?.startsWith('Numpad')) {
    if (/^[0-9]$/.test(e.key)) return `Digit${e.key}`
    if (e.key !== 'Unidentified' && e.key !== 'Clear') return KEY_TO_CODE[e.key] ?? e.key
  }
  if (e.code) return e.code
  if (/^[0-9]$/.test(e.key)) return `Digit${e.key}`
  return KEY_TO_CODE[e.key] ?? e.key
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified'])

export interface KeyLike {
  key: string
  code?: string
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  metaKey?: boolean
}

/** The combo of a key press, or null when it is a modifier on its own. */
export function comboOf(e: KeyLike): Combo | null {
  if (MODIFIER_KEYS.has(e.key)) return null
  return `${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.metaKey ? 'Meta+' : ''}${codeOf(e)}`
}

const CODE_LABEL: Record<string, string> = { BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Minus: '-', Equal: '=', Backquote: '`', Semicolon: ';', Quote: "'", Backslash: '\\' }
const ARROW_LABEL: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' }

/** What to show for a combo: `Shift+←`, `Option+1`, `N`. */
export function labelOf(combo: Combo): string {
  return combo
    .split('+')
    .map((p) => {
      if (p === 'Ctrl') return 'Ctrl'
      if (p === 'Alt') return altName()
      if (p === 'Shift') return 'Shift'
      if (p === 'Meta') return metaName()
      if (/^Key[A-Z]$/.test(p)) return p.slice(3)
      if (/^Digit\d$/.test(p)) return p.slice(5)
      return ARROW_LABEL[p] ?? CODE_LABEL[p] ?? p
    })
    .join('+')
}

// --- keys the browser keeps

/**
 * Keys the page is not given. NOT TRIED in real browsers: this list comes from documented behaviour of Chrome, Safari and Firefox on macOS
 * and Windows (tab and window keys, reload, address bar, back and forward, developer tools, quitting, the Cmd+1 to 9 and Ctrl+1 to 9 tab
 * switches), and a person should press each one in each browser and correct it. A key listed here is refused when it is bound; a key
 * that is not listed may still be taken by a browser or the system, and then it simply never reaches the page.
 * (Ctrl and Meta both stand for "the command key" here, so Cmd and Ctrl combinations are refused alike on every system.)
 */
export function reservedReason(combo: Combo): string | null {
  const parts = combo.split('+')
  const code = parts[parts.length - 1]!
  const mods = new Set(parts.slice(0, -1))
  const cmd = mods.has('Ctrl') || mods.has('Meta')
  const shift = mods.has('Shift')
  const alt = mods.has('Alt')
  const name = labelOf(combo)
  const tabs = `${name} is kept by the browser (it switches tabs or windows).`
  if (cmd && /^Digit[1-9]$/.test(code)) return `${name} is kept by the browser: Cmd or Ctrl with 1 to 9 switches tabs.`
  if (cmd && ['KeyW', 'KeyT', 'KeyN', 'KeyQ'].includes(code)) return `${name} is kept by the browser (it closes or opens a tab or window, or quits).`
  if (cmd && ['KeyR', 'KeyL', 'KeyD', 'KeyH', 'KeyM', 'KeyP', 'KeyS', 'KeyF', 'KeyO', 'KeyU'].includes(code)) return `${name} is kept by the browser or the system.`
  if (cmd && ['Tab', 'PageUp', 'PageDown', 'F4', 'F5'].includes(code)) return tabs
  if (cmd && (code === 'BracketLeft' || code === 'BracketRight')) return `${name} is kept by the browser (back and forward).`
  if (cmd && shift && ['KeyI', 'KeyJ', 'KeyC', 'KeyR', 'Delete', 'KeyB'].includes(code)) return `${name} is kept by the browser (developer tools, reload, bookmarks, history).`
  if (mods.has('Meta') && alt && ['KeyI', 'KeyJ', 'KeyC', 'ArrowLeft', 'ArrowRight'].includes(code)) return `${name} is kept by the browser (developer tools or tab switching).`
  if (mods.has('Meta') && ['Space', 'Tab', 'Backquote'].includes(code)) return `${name} is kept by the system.`
  if (alt && ['ArrowLeft', 'ArrowRight', 'F4', 'Tab', 'Space', 'Home'].includes(code) && !cmd) return `${name} is kept by the browser or the system (back, forward, close, switch window).`
  if (['F1', 'F5', 'F11', 'F12'].includes(code)) return `${name} is kept by the browser (help, reload, full screen, developer tools).`
  if (code === 'Tab' || code === 'Enter') return `${name} is kept for moving between buttons and pressing them.`
  return null
}

// --- the bindings

const patternKey = (p: Pattern, n: number): Combo[] => (p === 'plain' ? [`Digit${n}`] : p === 'shift' ? [`Shift+Digit${n}`] : p === 'alt' ? [`Alt+Digit${n}`] : [])

/** The pattern of a numbered row now. */
export const patternOf = (prefs: ShortcutPrefs | undefined, row: RowId): Pattern => prefs?.patterns?.[row] ?? ROWS.find((r) => r.id === row)!.start

/** The keys an action has now: its own setting, else its row's pattern, else its default. */
export function bindingsOf(prefs: ShortcutPrefs | undefined, id: string): Combo[] {
  const own = prefs?.keys?.[id]
  if (own) return own
  const row = rowOf(id)
  if (row) return patternKey(patternOf(prefs, row), Number(id.split('.')[1]))
  return actionById(id)?.defaults ?? []
}

/** The key to show for an action (the first it has), or null when it has none. */
export function keyLabel(prefs: ShortcutPrefs | undefined, id: string): string | null {
  const b = bindingsOf(prefs, id)[0]
  return b ? labelOf(b) : null
}

/** `Back to live (N)`, or just the text when the action has no key. */
export const withKey = (prefs: ShortcutPrefs | undefined, text: string, id: string): string => {
  const k = keyLabel(prefs, id)
  return k ? `${text} (${k})` : text
}

export interface Conflict {
  combo: Combo
  /** The action that has the key now. */
  other: string
  /** The one that would get it. */
  owner: string
}

/** The keys that `owners` have in `prefs` and another action has as well. */
export function conflictsOf(prefs: ShortcutPrefs | undefined, owners: string[]): Conflict[] {
  const out: Conflict[] = []
  for (const owner of owners)
    for (const combo of bindingsOf(prefs, owner))
      for (const a of ACTIONS)
        if (!owners.includes(a.id) && bindingsOf(prefs, a.id).includes(combo)) out.push({ combo, other: a.id, owner })
  return out
}

/** Gives `owner` just this key. Another action's own key setting is not touched (see {@link moveKeys}). */
export function setKey(prefs: ShortcutPrefs | undefined, id: string, combo: Combo | null): ShortcutPrefs {
  return { ...prefs, keys: { ...prefs?.keys, [id]: combo ? [combo] : [] } }
}

/** Picks a row's pattern: every box of the row goes back to it (a box of its own is dropped). */
export function setPattern(prefs: ShortcutPrefs | undefined, row: RowId, pattern: Pattern): ShortcutPrefs {
  const keys = { ...prefs?.keys }
  for (const k of Object.keys(keys)) if (rowOf(k) === row) delete keys[k]
  return { ...prefs, patterns: { ...prefs?.patterns, [row]: pattern }, keys }
}

/** Takes each conflicting key away from the action that had it (its other keys stay). */
export function moveKeys(prefs: ShortcutPrefs, conflicts: Conflict[]): ShortcutPrefs {
  const keys = { ...prefs.keys }
  for (const c of conflicts) keys[c.other] = bindingsOf({ ...prefs, keys }, c.other).filter((x) => x !== c.combo)
  return { ...prefs, keys }
}

/** The ids of every box of a row. */
export const rowIds = (row: RowId): string[] => ACTIONS.filter((a) => rowOf(a.id) === row).map((a) => a.id)

/** The key of an event as the handler's map names it. */
export const mapKey = (combo: Combo): string => `combo:${combo}`
