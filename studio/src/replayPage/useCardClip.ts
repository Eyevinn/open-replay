import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Clip } from '../model'
import { cardClip, newestClip } from './quickLogic'

export interface CardCtl {
  /** The clip on the card, or null for the empty card. */
  clip: Clip | null
  /** True when the card's clip is the newest: the label reads LAST CLIP, otherwise SELECTED. */
  isLast: boolean
  /** Counts up with every saved clip: the card flashes when it changes. */
  flash: number
  /** The card's clip is this one (a click, play or cue anywhere on the page). */
  pick: (id: string) => void
  /** A clip was just saved: the card takes it and flashes. */
  saved: (clip: Clip) => void
}

/** Which clip the Last clip card shows (#8): the last one picked or opened, else the newest; a new clip always wins. */
export function useCardClip(clips: Clip[], openId: string | null): CardCtl {
  const [picked, setPicked] = useState<string | null>(null)
  const [flash, setFlash] = useState(0)
  useEffect(() => {
    if (openId) setPicked(openId)
  }, [openId])
  const pick = useCallback((id: string) => setPicked(id), [])
  const saved = useCallback((c: Clip) => {
    setPicked(c.id)
    setFlash((n) => n + 1)
  }, [])
  return useMemo(() => {
    const clip = cardClip(clips, picked)
    return { clip, isLast: clip !== null && clip.id === newestClip(clips)?.id, flash, pick, saved }
  }, [clips, picked, flash, pick, saved])
}
