import { useCallback, useEffect, useRef, useState } from 'react'
import { playlistRun, playPlaylist, stopPlaylist, type PlaylistRun } from '../lib/replayApi'
import { toast } from './overlays'
import { RUN_POLL_MS } from './playlistTabLogic'

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The backend's run of a playlist on a group's clip player A (#10 part B). The Studio does not chain entries: it starts, stops and reads the runner. */
export interface RunCtl {
  /** The last status the backend gave, or null before the first answer. */
  run: PlaylistRun | null
  /** A run is going (the runner's state is `running`). */
  active: boolean
  /** PUT: from the first entry. Refused (409, ...) with the backend's message as a toast; answers whether it started. */
  play: (playlistId: string, secondsAfter: number) => Promise<boolean>
  /** DELETE: ends the run. */
  stop: () => Promise<void>
}

/**
 * Reads the run once on mount (a run started earlier carries on) and again every `RUN_POLL_MS` while one is going; the
 * timer is cleared when the run ends and on unmount. `enabled: false` asks nothing.
 */
export function usePlaylistRun(groupId: string, enabled = true): RunCtl {
  const [run, setRun] = useState<PlaylistRun | null>(null)
  // A poll that started before a Play or Stop must not overwrite its answer.
  const epoch = useRef(0)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const read = useCallback(() => {
    const at = epoch.current
    playlistRun(groupId).then(
      (r) => {
        if (live.current && at === epoch.current && r) setRun(r)
      },
      () => undefined, // not answering is not a run
    )
  }, [groupId])

  useEffect(() => {
    if (enabled) read()
  }, [enabled, read])

  const active = run?.running === true
  useEffect(() => {
    if (!enabled || !active) return
    const t = setInterval(read, RUN_POLL_MS)
    return () => clearInterval(t)
  }, [enabled, active, read])

  const play = useCallback(
    async (playlistId: string, secondsAfter: number) => {
      epoch.current++
      try {
        const r = await playPlaylist(groupId, playlistId, 'a', { preview: true, secondsAfter })
        if (live.current) setRun(r)
        return true
      } catch (e) {
        toast(why(e)) // a 409 carries the backend's own words, e.g. that Strom's clip queue is not there yet
        return false
      }
    },
    [groupId],
  )

  const stop = useCallback(async () => {
    epoch.current++
    try {
      const r = await stopPlaylist(groupId)
      if (live.current) setRun(r)
    } catch (e) {
      toast(`Could not stop the playlist: ${why(e)}`)
    }
  }, [groupId])

  return { run, active, play, stop }
}
