import { useRef, useState, type KeyboardEvent } from 'react'
import { useCardNames } from '../replayPage/cardNames'
import { LENGTHS } from '../replayPage/quickLogic'
import {
  ACTIONS,
  ROWS,
  SPEED_PRESETS,
  actionById,
  altName,
  comboOf,
  conflictsOf,
  keyLabel,
  labelOf,
  moveKeys,
  numberedId,
  patternOf,
  reservedReason,
  rowIds,
  setKey,
  setPattern,
  type Conflict,
  type NumberedRow,
  type Pattern,
  type ShortcutAction,
  type ShortcutPrefs,
} from '../replayPage/shortcuts'
import { actions, useData } from '../state/store'

interface Pending {
  next: ShortcutPrefs
  conflicts: Conflict[]
}

/** The Shortcuts tab of Settings (#193): numbered buttons as rows of boxes, the single actions in two lists, and the notes. */
export function ShortcutsTab() {
  const { settings, playlists } = useData()
  const names = useCardNames()
  const prefs = settings.shortcuts
  const [capturing, setCapturing] = useState<string | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const captured = useRef(false)

  const save = (next: ShortcutPrefs | undefined) => actions.updateSettings({ shortcuts: next })
  const nameOf = (id: string) => actionById(id)?.name ?? id

  /** Applies a change, or asks first when a key it gives away is used by another action. */
  const propose = (next: ShortcutPrefs, owners: string[]) => {
    const conflicts = conflictsOf(next, owners)
    if (conflicts.length === 0) {
      setPending(null)
      return save(next)
    }
    setPending({ next, conflicts })
  }

  const onKey = (id: string) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (capturing !== id) return
    e.preventDefault()
    e.stopPropagation()
    captured.current = true
    if (e.key === 'Escape') return setCapturing(null)
    if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      setCapturing(null)
      setRefused(null)
      setPending(null)
      return save(setKey(prefs, id, null))
    }
    const combo = comboOf(e.nativeEvent)
    if (!combo) return // a modifier on its own: wait for the key
    setCapturing(null)
    const reason = reservedReason(combo)
    if (reason) {
      setPending(null)
      return setRefused(reason)
    }
    setRefused(null)
    propose(setKey(prefs, id, combo), [id])
  }

  // A function, not a component: a component made here would be new on every render and lose the focus that capture needs.
  const keyCap = (id: string) => {
    const label = keyLabel(prefs, id)
    const listening = capturing === id
    const cap = listening ? 'Press a key…' : (label ?? '–')
    return (
      <button
        type="button"
        key={id}
        className={`kcap${label ? '' : ' empty'}${listening ? ' listening' : ''}`}
        aria-label={`Key for ${nameOf(id)}`}
        title="Click, then press the key. Esc cancels, Backspace clears."
        onClick={() => setCapturing(listening ? null : id)}
        onKeyDown={onKey(id)}
        onKeyUp={(e) => {
          // Capture ends on keydown; the keyup of that same press must not click the button (Space) and start it again.
          if (listening || captured.current) e.preventDefault()
          captured.current = false
        }}
        onBlur={() => capturing === id && setCapturing(null)}
      >
        {cap}
      </button>
    )
  }

  const boxName = (row: NumberedRow, i: number): string | null => {
    if (row.id === 'camera') return `Camera ${i + 1}`
    if (row.id === 'tag') return names.tags[i] ?? settings.markTags[i] ?? null
    if (row.id === 'playlist') return names.playlists[i] ?? [...new Set((playlists ?? []).map((p) => p.name))][i] ?? null
    if (row.id === 'length') return (settings.replayLengths ?? LENGTHS)[i] === undefined ? null : `${(settings.replayLengths ?? LENGTHS)[i]} s`
    return `${SPEED_PRESETS[i]} %`
  }

  const patternChoices = (row: NumberedRow): { id: Pattern; label: string }[] => {
    const span = `1–${row.count}`
    return [
      ...(row.id === 'camera' ? [{ id: 'plain' as const, label: span }] : []),
      { id: 'shift', label: `Shift+${span}` },
      { id: 'alt', label: `${altName()}+${span}` },
      { id: 'none', label: 'None' },
    ]
  }

  const singles = (groups: string[]): ShortcutAction[] => ACTIONS.filter((a) => groups.includes(a.group) && !/\.\d+$/.test(a.id))
  const list = (title: string, items: ShortcutAction[]) => (
    <section className="panel">
      <h2>{title}</h2>
      <ul className="krows">
        {items.map((a) => (
          <li key={a.id}>
            <span>{a.name}</span>
            {keyCap(a.id)}
          </li>
        ))}
      </ul>
    </section>
  )

  const first = pending?.conflicts[0]
  const more = pending ? pending.conflicts.length - 1 : 0
  return (
    <>
      {pending && first && (
        <div className="knote warn" role="alert">
          <span>
            {labelOf(first.combo)} is already used by {nameOf(first.other)}
            {more > 0 ? ` (and ${more} more)` : ''}. Use it for {pending.conflicts.length > 1 ? 'these' : nameOf(first.owner)} instead?
          </span>
          <button type="button" onClick={() => (save(moveKeys(pending.next, pending.conflicts)), setPending(null))}>
            Move it here
          </button>
          <button type="button" onClick={() => setPending(null)}>
            Keep it there
          </button>
        </div>
      )}
      {refused && (
        <div className="knote bad" role="alert">
          {refused} Pick another key.
        </div>
      )}

      <section className="panel">
        <h2>Numbered buttons</h2>
        <p className="muted">Pick a pattern for a whole row, or click a box to give it a key of its own.</p>
        {ROWS.map((row) => (
          <div key={row.id} className="krow" role="group" aria-label={row.title}>
            <div className="krow-head">
              <b>{row.title}</b>
              <div className="kpat" role="radiogroup" aria-label={`${row.title}: key pattern`}>
                {patternChoices(row).map((c) => (
                  <button key={c.id} type="button" role="radio" aria-checked={patternOf(prefs, row.id) === c.id} className={patternOf(prefs, row.id) === c.id ? 'on' : undefined} onClick={() => (setRefused(null), propose(setPattern(prefs, row.id, c.id), rowIds(row.id)))}>
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="kboxes">
              {Array.from({ length: row.count }, (_, i) => {
                const id = numberedId(row.id, i + 1)
                const name = boxName(row, i)
                return (
                  <div key={id} className={`kbox${name === null ? ' dim' : ''}`}>
                    <span className="kn">{i + 1}</span>
                    <span className="kname">{name ?? ''}</span>
                    {keyCap(id)}
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </section>

      {list('Playback', singles(['Transport', 'Screens', 'Speed', 'Graphics']))}
      {list('Marks, clips and playlist', singles(['Marks and clips', 'Playlist']))}

      <section className="panel">
        <p className="muted">
          Esc always closes what is open. A key typed in a text field is never a shortcut. The playlist keys work while the Playlist tab is open.
        </p>
        <div>
          <button type="button" onClick={() => (setPending(null), setRefused(null), save(undefined))}>
            Reset to defaults
          </button>
        </div>
      </section>
    </>
  )
}

