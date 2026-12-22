import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { displayName, groupStreams } from '../lib/sourceGroups'
import type { AudioChannel, Stream } from '../model'
import { actions, useData } from '../state/store'

/** How long after the last key a name is saved. Leaving the field or pressing Enter saves at once. */
export const SAVE_AFTER_MS = 400
/** How long "Saved" is on screen; the fade in ui.css takes as long. */
const SAVED_FOR_MS = 1200
const MAX_LENGTH = 24

const keyOf = (streamId: string, index: number) => `${streamId}:${index}`
const channelsOf = (s: Stream): AudioChannel[] => s.channels ?? []

/** Settings > Sound (#254): each camera's audio tracks and their names, which the backend keeps. */
export function SoundTab() {
  const { store } = useData()
  const cameras = useMemo(() => groupStreams(store.streams).flatMap((g) => g.streams.map((s) => ({ s, name: displayName(s, g) }))), [store.streams])

  const [pickedId, setPickedId] = useState<string | null>(null)
  const picked = cameras.find((c) => c.s.id === pickedId) ?? cameras[0]
  // The first camera is picked when the tab opens, and stays picked when the list changes.
  useEffect(() => {
    if (picked && picked.s.id !== pickedId) setPickedId(picked.s.id)
  }, [picked, pickedId])

  /** What has been typed in a field, kept until it is saved and the field is left; without it the field shows the saved name. */
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const textOf = (s: Stream, c: AudioChannel) => drafts[keyOf(s.id, c.index)] ?? c.name ?? ''

  /** Names typed and not yet sent. */
  const waiting = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => void }>())
  /** How many saves of each field have not been answered, and the fields whose last save was refused. */
  const sending = useRef(new Map<string, number>())
  const refused = useRef(new Set<string>())
  const [saved, setSaved] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(0), SAVED_FOR_MS)
    return () => clearTimeout(timer)
  }, [saved])

  /** Back to the saved name, once nothing typed in the field could be lost by it. */
  const release = (key: string) => {
    if (waiting.current.has(key) || sending.current.get(key) || refused.current.has(key)) return
    if (document.activeElement?.getAttribute('data-track') === key) return
    setDrafts(({ [key]: _gone, ...rest }) => rest)
  }

  const flush = (key: string) => {
    const w = waiting.current.get(key)
    if (!w) return
    clearTimeout(w.timer)
    waiting.current.delete(key)
    w.send()
  }
  // Leaving the tab sends what is still waiting.
  useEffect(() => () => [...waiting.current.keys()].forEach(flush), [])

  const type = (streamId: string, index: number, text: string) => {
    const key = keyOf(streamId, index)
    setDrafts((d) => ({ ...d, [key]: text }))
    clearTimeout(waiting.current.get(key)?.timer)
    const send = () => {
      sending.current.set(key, (sending.current.get(key) ?? 0) + 1)
      const answered = () => sending.current.set(key, sending.current.get(key)! - 1)
      actions.nameChannel(streamId, index, text.trim()).then(
        () => {
          answered()
          refused.current.delete(key)
          setError('')
          setSaved((n) => n + 1)
          release(key)
        },
        (e: unknown) => {
          answered()
          refused.current.add(key)
          setError(`The name was not saved: ${e instanceof Error ? e.message : String(e)}`)
        },
      )
    }
    waiting.current.set(key, { send, timer: setTimeout(() => flush(key), SAVE_AFTER_MS) })
  }

  const leave = (key: string) => {
    flush(key)
    release(key)
  }

  const fields = useRef(new Map<number, HTMLInputElement>())
  const [focusOn, setFocusOn] = useState<{ index: number } | null>(null)
  useEffect(() => {
    if (focusOn) fields.current.get(focusOn.index)?.focus()
  }, [focusOn])

  const enter = (e: KeyboardEvent<HTMLInputElement>, at: number) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || !picked) return
    e.preventDefault()
    const channels = channelsOf(picked.s)
    const next = channels[at + 1]
    if (next) return fields.current.get(next.index)?.focus()
    // The cameras after this one, then from the top, this one last: the first with a track that has no name.
    const from = cameras.indexOf(picked) + 1
    for (const cam of [...cameras.slice(from), ...cameras.slice(0, from)]) {
      const unnamed = channelsOf(cam.s).find((c) => !textOf(cam.s, c).trim())
      if (!unnamed) continue
      e.currentTarget.blur()
      setPickedId(cam.s.id)
      setFocusOn({ index: unnamed.index })
      return
    }
    e.currentTarget.blur()
  }

  return (
    <section className="panel sound-panel">
      <h2>Audio tracks</h2>
      <p className="muted">Each camera has its own audio. Pick a camera and name its tracks.</p>
      {saved > 0 && (
        <span key={saved} className="sound-saved small" role="status">
          Saved
        </span>
      )}
      {cameras.length === 0 && store.status === 'error' && (
        <p className="error" role="alert">
          The store could not be read: {store.error}
        </p>
      )}
      <div className="sound-cameras" role="group" aria-label="Camera">
        {cameras.map(({ s, name }) => (
          <button key={s.id} type="button" aria-pressed={s.id === picked?.s.id} className={s.id === picked?.s.id ? 'on' : undefined} onClick={() => setPickedId(s.id)}>
            {name}
          </button>
        ))}
      </div>
      {picked && channelsOf(picked.s).length === 0 && <p className="muted">{picked.name} has no sound</p>}
      {picked &&
        channelsOf(picked.s).map((c, at) => {
          const key = keyOf(picked.s.id, c.index)
          return (
            <label key={key} className="sound-track">
              <span className="mono">A{c.index + 1}</span>
              <input
                type="text"
                data-track={key}
                ref={(el) => {
                  if (el) fields.current.set(c.index, el)
                  else fields.current.delete(c.index)
                }}
                value={textOf(picked.s, c)}
                placeholder={`Track ${c.index + 1}`}
                maxLength={MAX_LENGTH}
                onChange={(e) => type(picked.s.id, c.index, e.target.value)}
                onBlur={() => leave(key)}
                onKeyDown={(e) => enter(e, at)}
              />
            </label>
          )
        })}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
