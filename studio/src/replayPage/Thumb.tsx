import { useEffect, useState } from 'react'
import type { Clip } from '../model'
import { thumbUrl } from '../lib/thumbUrl'

/** How long a row waits before asking again for an image the server has not made yet (a clip just made, a replay not running), once per entry. */
export const THUMB_RETRY_MS = [3_000, 10_000, 30_000]

/**
 * The picture of a clip row or playlist row: the still the API keeps for the camera, scaled into the box with its aspect ratio kept. Until there is one
 * (or when there will be none) the box stays as the empty placeholder. A clip the server marked as having no footage for this In and camera is not asked for.
 */
export function Thumb({ clip, streamId }: { clip: Pick<Clip, 'id' | 'inT' | 'thumbs'>; streamId: string }) {
  const marker = clip.thumbs?.[streamId]
  const noFootage = marker?.inT === clip.inT && marker.state === 'nofootage'
  const key = `${clip.id}|${streamId}|${clip.inT}`
  // The state belongs to one picture: a moved In or another camera starts again (the state of the last key is ignored, not carried over).
  const [st, setSt] = useState({ key, tries: 0, loaded: false, failed: false })
  const cur = st.key === key ? st : { key, tries: 0, loaded: false, failed: false }
  useEffect(() => {
    if (!cur.failed || cur.loaded || cur.tries >= THUMB_RETRY_MS.length) return
    const t = setTimeout(() => setSt({ key, tries: cur.tries + 1, loaded: false, failed: false }), THUMB_RETRY_MS[cur.tries])
    return () => clearTimeout(t)
  }, [key, cur.failed, cur.loaded, cur.tries])
  return (
    <div className={`thumb${cur.loaded ? ' has' : ''}`}>
      {!noFootage && (
        <img
          key={cur.tries}
          src={thumbUrl(clip.id, streamId, clip.inT, cur.tries)}
          alt=""
          draggable={false}
          onLoad={() => setSt({ ...cur, loaded: true, failed: false })}
          onError={() => setSt({ ...cur, failed: true })}
        />
      )}
    </div>
  )
}
