import { useEffect, useRef, useState } from 'react'

/**
 * True once a clip player has gone back to live (#66): `live` turned true after it was seen not live while `clipId` was held. A player that
 * still reports live from before the clip was cued (stale, until the next state update) does not count, so Cue or Play never ends the clip
 * at once. `clipId` null (no clip held) is false. A new `clipId` starts again.
 */
export function useWentLive(clipId: string | null, live: boolean | null | undefined): boolean {
  const seen = useRef<{ id: string | null; notLive: boolean }>({ id: null, notLive: false })
  const [went, setWent] = useState<string | null>(null)
  useEffect(() => {
    if (seen.current.id !== clipId) seen.current = { id: clipId, notLive: false }
    if (clipId === null) return setWent(null)
    if (live !== true) {
      seen.current.notLive = true
      setWent(null) // the clip was cued again (or the player left live): it is on the player again
    } else if (seen.current.notLive) setWent(clipId)
  }, [clipId, live])
  return clipId !== null && went === clipId
}
