import { useEffect, useState } from 'react'
import { libraryApi } from '../lib/libraryApi'
import { TransitionFields } from '../replayPage/TransitionFields'
import { useTransitionNote } from '../replayPage/useTransitionNote'
import { BUILT_IN_DEFAULTS, type FullTransition } from '../replayPage/transitionFieldsModel'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The system's audio transition defaults (#309). Read when Settings opens; each change is saved on its own. */
export function AudioTransitionSettings() {
  const [values, setValues] = useState<FullTransition | null>(null)
  const [error, setError] = useState('')
  const note = useTransitionNote()
  useEffect(() => {
    libraryApi
      .audioTransitionDefaults()
      .then((d) => setValues({ ...BUILT_IN_DEFAULTS, ...d }))
      .catch((e) => setError(`The defaults could not be read: ${message(e)}`))
  }, [])
  const change = async (patch: Partial<FullTransition>) => {
    setError('')
    const before = values!
    setValues({ ...before, ...patch })
    try {
      const saved = await libraryApi.patchAudioTransitionDefaults(patch)
      setValues((v) => ({ ...v!, ...saved }))
    } catch (e) {
      setValues((v) => ({ ...v!, ...Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof FullTransition]])) }))
      setError(`Not saved: ${message(e)}`)
    }
  }
  return (
    <section className="panel" aria-labelledby="audio-transitions-title">
      <h2 id="audio-transitions-title">Audio transitions</h2>
      <p className="muted">The defaults are used for new playlists. Playlists that exist keep their own settings.</p>
      {note && <p className="muted small">{note}</p>}
      {values && <TransitionFields values={values} onChange={(p) => void change(p)} />}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
