import { useCallback, useEffect, useRef, useState } from 'react'
import { playlistRun, playPlaylist, stopPlaylist, type PlayerId, type PlaylistRun } from '../lib/replayApi'
import { toast } from './overlays'
import { RUN_POLL_MS } from './playlistTabLogic'

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * The backend's run of a playlist on one of a group's clip players (#10 part B): A, which is PGM's, or B, which is PRV's (the
 * selected screen's, ADR-0007). The Studio does not chain entries: it starts, stops and reads the runner.
 */
export interface RunCtl {
  /** The last status the backend gave, or null before the first answer. */
  run: PlaylistRun | null
  /** A run is going (the runner's state is `running`). */
  active: boolean
  /**
   * PUT: from the first entry (or `startIndex`). On PGM it is cut to program, so it plays on air and PRV is not touched (#42); on PRV it
   * plays in preview, and Take puts it on air. Refused (409, ...) with the backend's message as a toast; answers whether it started.
   */
  play: (playlistId: string, secondsAfter: number, startIndex?: number) => Promise<boolean>
  /** DELETE: ends the run. */
  stop: () => Promise<void>
}

/**
 * Reads the run once on mount (a run started earlier carries on) and again every `RUN_POLL_MS` while one is going; the
 * timer is cleared when the run ends and on unmount. `enabled: false` asks nothing.
 */
export function usePlaylistRun(groupId: string, enabled = true, player: PlayerId = 'a', takes: boolean = player === 'a'): RunCtl {
  // One status per player, so that a run on A keeps its state while the operator works on PRV (B), and the other way round.
  const [runs, setRuns] = useState<Record<PlayerId, PlaylistRun | null>>({ a: null, b: null })
  const run = runs[player]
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
    playlistRun(groupId, player).then(
      (r) => {
        if (live.current && at === epoch.current && r) setRuns((m) => ({ ...m, [player]: r }))
      },
      () => undefined, // not answering is not a run
    )
  }, [groupId, player])

  // Read again when the player changes: the run on the other player may have moved on meanwhile.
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
    async (playlistId: string, secondsAfter: number, startIndex?: number) => {
      epoch.current++
      try {
        // On PGM the player is cut to program by the backend, and PRV is left as it is (a Take would swap it). On PRV it plays in preview.
        const r = await playPlaylist(groupId, playlistId, player, { preview: !takes, program: takes, secondsAfter, startIndex })
        if (live.current) setRuns((m) => ({ ...m, [player]: r }))
        return true
      } catch (e) {
        toast(why(e)) // a 409 carries the backend's own words, e.g. that Strom's clip queue is not there yet
        return false
      }
    },
    [groupId, player, takes],
  )

  const stop = useCallback(async () => {
    epoch.current++
    try {
      const r = await stopPlaylist(groupId, player)
      if (live.current) setRuns((m) => ({ ...m, [player]: r }))
    } catch (e) {
      toast(`Could not stop the playlist: ${why(e)}`)
    }
  }, [groupId, player])

  return { run, active, play, stop }
}
