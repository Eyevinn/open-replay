import { useEffect, useId, useRef, useState } from 'react'
import { MsInput } from './TransitionFields'
import { NUMBERS } from './transitionFieldsModel'
import { VIDEO_CHOICES, VIDEO_DEFAULTS, type FullVideoTransition, type VideoEntryKey, type VideoKey } from './videoTransitionModel'
import './transitionFields.css'

/** The settings of several entries, or of one level: `undefined` where the entries differ. */
export type ShownVideo = { [K in VideoKey]?: FullVideoTransition[K] }

/**
 * The video transition settings (#331): type and duration first, the rest behind "More". Only the setting that is changed is passed on. With
 * `entry`, each setting says whether it is the entry's own or the playlist's and can be reset, `off` says which have no use for the type, and
 * there are no playlist fades.
 */
export function VideoFields({ values, onChange, entry }: {
  values: ShownVideo
  onChange: (patch: Partial<FullVideoTransition>) => void
  entry?: { own: ReadonlySet<VideoKey>; onReset: (key: VideoEntryKey) => void; off: (key: VideoEntryKey) => boolean }
}) {
  const [more, setMore] = useState(false)
  const id = useId()
  const off = (key: VideoEntryKey) => entry?.off(key) ?? false

  const source = (key: VideoEntryKey, name: string) =>
    entry && (
      <span className="tsource">
        {entry.own.has(key) ? (
          <>
            <b>Own</b>
            <button type="button" aria-label={`Reset ${name} to the playlist's`} onClick={() => entry.onReset(key)}>
              Reset
            </button>
          </>
        ) : (
          'From playlist'
        )}
      </span>
    )

  const choice = (key: keyof typeof VIDEO_CHOICES, label: string) => (
    <div className="tfield">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <select id={`${id}-${key}`} value={values[key] ?? ''} disabled={off(key)} onChange={(e) => onChange({ [key]: e.target.value } as Partial<FullVideoTransition>)}>
        {values[key] === undefined && <option value="" disabled>Mixed</option>}
        {VIDEO_CHOICES[key].map(([v, text]) => (
          <option key={v} value={v}>{text}</option>
        ))}
      </select>
      {source(key, label)}
    </div>
  )

  const number = (key: 'durationMs' | 'fadeInMs' | 'fadeOutMs') => (
    <div className="tfield">
      <label htmlFor={`${id}-${key}`}>{NUMBERS[key].label}</label>
      <MsInput id={`${id}-${key}`} name={key} value={values[key]} disabled={key === 'durationMs' && off(key)} onSave={(v) => onChange({ [key]: v })} />
      {key === 'durationMs' && source(key, 'Duration')}
    </div>
  )

  return (
    <div className="tfields">
      {choice('type', 'Transition type')}
      {number('durationMs')}
      <button type="button" className="tmore" aria-expanded={more} onClick={() => setMore(!more)}>
        {more ? 'Less' : 'More'}
      </button>
      {more && (
        <>
          {choice('alignment', 'Alignment')}
          {choice('curve', 'Curve')}
          <div className="tfield">
            <label htmlFor={`${id}-fadeColour`}>Fade colour</label>
            <ColourInput id={`${id}-fadeColour`} value={values.fadeColour} disabled={off('fadeColour')} onSave={(fadeColour) => onChange({ fadeColour })} />
            {source('fadeColour', 'Fade colour')}
          </div>
          {choice('wipeDirection', 'Wipe direction')}
          {!entry && number('fadeInMs')}
          {!entry && number('fadeOutMs')}
        </>
      )}
    </div>
  )
}

/**
 * The browser's colour picker. It saves when a colour has been chosen (the native `change`), not on every move in the picker, which React's
 * `onChange` would report. A colour input cannot be empty: where the entries differ it says so, and black, which it then holds, has a button.
 */
function ColourInput({ id, value, disabled, onSave }: { id: string; value: string | undefined; disabled: boolean; onSave: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const shown = value ?? VIDEO_DEFAULTS.fadeColour
  useEffect(() => {
    ref.current!.value = shown
  }, [shown])
  useEffect(() => {
    const el = ref.current!
    const save = () => onSave(el.value)
    el.addEventListener('change', save)
    return () => el.removeEventListener('change', save)
  })
  return (
    <>
      <input ref={ref} id={id} type="color" defaultValue={shown} disabled={disabled} />
      {value === undefined && (
        <>
          <span className="muted small">Mixed</span>
          <button type="button" disabled={disabled} onClick={() => onSave(VIDEO_DEFAULTS.fadeColour)}>
            Set black
          </button>
        </>
      )}
    </>
  )
}
