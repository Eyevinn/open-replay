import { useId, useState } from 'react'
import { CHOICES, NUMBERS, parseMs, type FullTransition, type NumberKey, type TransitionKey } from './transitionFieldsModel'
import './transitionFields.css'

/** The settings of several entries, or of one level: `undefined` where the entries differ. */
export type ShownTransition = { [K in TransitionKey]?: FullTransition[K] }

/**
 * The audio transition settings (#309): type and duration first, alignment, offset and curve behind "More". Only the setting that is changed is
 * passed on. With `entry`, each setting says whether it is the entry's own or the playlist's and can be reset, and there are no playlist fades.
 */
export function TransitionFields({ values, onChange, entry }: {
  values: ShownTransition
  onChange: (patch: Partial<FullTransition>) => void
  entry?: { own: ReadonlySet<TransitionKey>; onReset: (key: TransitionKey) => void; durationOff: boolean; curveOff: boolean }
}) {
  const [more, setMore] = useState(false)
  const id = useId()

  const source = (key: TransitionKey, name: string) =>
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

  const choice = (key: keyof typeof CHOICES, label: string, disabled = false) => (
    <div className="tfield">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <select id={`${id}-${key}`} value={values[key] ?? ''} disabled={disabled} onChange={(e) => onChange({ [key]: e.target.value } as Partial<FullTransition>)}>
        {values[key] === undefined && <option value="" disabled>Mixed</option>}
        {CHOICES[key].map(([v, text]) => (
          <option key={v} value={v}>{text}</option>
        ))}
      </select>
      {source(key, label)}
    </div>
  )

  const number = (key: NumberKey, disabled = false) => (
    <div className="tfield">
      <label htmlFor={`${id}-${key}`}>{NUMBERS[key].label}</label>
      <MsInput id={`${id}-${key}`} name={key} value={values[key]} disabled={disabled} onSave={(v) => onChange({ [key]: v })} />
      {source(key, NUMBERS[key].label.replace(' (ms)', ''))}
    </div>
  )

  return (
    <div className="tfields">
      {choice('type', 'Transition type')}
      {number('durationMs', entry?.durationOff)}
      {!entry && number('fadeInMs')}
      {!entry && number('fadeOutMs')}
      <button type="button" className="tmore" aria-expanded={more} onClick={() => setMore(!more)}>
        {more ? 'Less' : 'More'}
      </button>
      {more && (
        <>
          {choice('alignment', 'Alignment')}
          {number('offsetMs')}
          {choice('curve', 'Crossfade curve', entry?.curveOff)}
        </>
      )}
    </div>
  )
}

/** A field of whole milliseconds, saved on Enter or when it is left. What is outside the limits stays in the field with the reason and is not saved. */
export function MsInput({ id, name, value, disabled, onSave }: { id: string; name: NumberKey; value: number | undefined; disabled?: boolean; onSave: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  const shown = value === undefined ? '' : String(value)
  const save = () => {
    if (draft === null) return
    if (draft.trim() === shown) return void (setDraft(null), setError(''))
    const r = parseMs(name, draft)
    if ('error' in r) return setError(r.error)
    setDraft(null)
    setError('')
    onSave(r.value)
  }
  return (
    <>
      <input
        id={id}
        type="text"
        inputMode={NUMBERS[name].min < 0 ? 'text' : 'numeric'}
        size={6}
        disabled={disabled}
        value={draft ?? shown}
        placeholder={value === undefined ? 'Mixed' : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => { setDraft(e.target.value); setError('') }}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && save()}
      />
      {error && <span className="error terror" role="alert" id={`${id}-error`}>{error}</span>}
    </>
  )
}
