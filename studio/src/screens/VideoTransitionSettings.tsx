import { useEffect, useState } from 'react'
import { libraryApi } from '../lib/libraryApi'
import { useVideoTransitionNote } from '../replayPage/useTransitionNote'
import { VideoFields } from '../replayPage/VideoFields'
import { VIDEO_DEFAULTS, type FullVideoTransition } from '../replayPage/videoTransitionModel'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The system's video transition defaults (#331). Read when Settings opens; each change is saved on its own. */
export function VideoTransitionSettings() {
  const [values, setValues] = useState<FullVideoTransition | null>(null)
  const [error, setError] = useState('')
  const note = useVideoTransitionNote()
  useEffect(() => {
    libraryApi
      .videoTransitionDefaults()
      .then((d) => setValues({ ...VIDEO_DEFAULTS, ...d }))
      .catch((e) => setError(`The defaults could not be read: ${message(e)}`))
  }, [])
  const change = async (patch: Partial<FullVideoTransition>) => {
    setError('')
    const before = values!
    setValues({ ...before, ...patch })
    try {
      const saved = await libraryApi.patchVideoTransitionDefaults(patch)
      setValues((v) => ({ ...v!, ...saved }))
    } catch (e) {
      setValues((v) => ({ ...v!, ...Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof FullVideoTransition]])) }))
      setError(`Not saved: ${message(e)}`)
    }
  }
  return (
    <section className="panel" aria-labelledby="video-transitions-title">
      <h2 id="video-transitions-title">Video transitions</h2>
      <p className="muted">The defaults are used for new playlists. Playlists that exist keep their own settings.</p>
      {note && <p className="muted small">{note}</p>}
      {values && <VideoFields values={values} onChange={(p) => void change(p)} />}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
