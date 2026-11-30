import { useCallback, useEffect, useRef, useState } from 'react'
import { playlistRun, playPlaylist, stopPlaylist, take, type PlaylistRun } from '../lib/replayApi'
import { ApiError } from '../lib/api'
import { toast } from './overlays'
import { RUN_POLL_MS } from './playlistTabLogic'

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The backend's run of a playlist on a group's clip player A (#10 part B). The Studio does not chain entries: it starts, stops and reads the runner. */
export interface RunCtl {
  /** The last status the backend gave, or null before the first answer. */
  run: PlaylistRun | null
  /** A run is going (the runner's state is `running`). */
  active: boolean
  /**
   * PUT: from the first entry (or `startIndex`), then `take` so it plays on PGM (#42). Refused (409, ...) with the backend's message as a
   * toast; answers whether it started.
   */
  play: (playlistId: string, secondsAfter: number, startIndex?: number) => Promise<boolean>
  /** DELETE: ends the run. */
  stop: () => Promise<void>
  /** The run ended in `failed` and nobody has dismissed it: the playlist and the backend's words. */
  failure: { playlistId?: string; error: string } | null
  /** Takes the failed note away (Play, Stop and opening another playlist do). */
  dismissFailure: () => void
}

const FAILED_TEXT = 'The playlist run failed.'

/**
 * A playlist starts on clip player A in preview; a playlist always runs on PGM, so the Studio takes it (the interim step
 * until Eyevinn/open-replay#11 starts it on program directly). Take answers 409 when the source in preview is already on
 * air (a restart while A is on program): that is where we want it, so it is no error. Any other refusal is told, and the
 * run still goes on in preview.
 */
async function toProgram(groupId: string) {
  try {
    await take(groupId)
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return
    toast(`The playlist started but could not go to program: ${why(e)}`)
  }
}

/**
 * Reads the run once on mount (a run started earlier carries on) and again every `RUN_POLL_MS` while one is going; the
 * timer is cleared when the run ends and on unmount. `enabled: false` asks nothing.
 */
export function usePlaylistRun(groupId: string, enabled = true): RunCtl {
  const [run, setRun] = useState<PlaylistRun | null>(null)
  const [failure, setFailure] = useState<RunCtl['failure']>(null)
  // `running` of the last answer taken; undefined before the first.
  const was = useRef<boolean | undefined>(undefined)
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
        if (!live.current || at !== epoch.current || !r) return
        const error = r.error || FAILED_TEXT
        if (r.state === 'failed') {
          // Running then failed: tell it once (polling stops with it). Failed on the first read: show the note only.
          if (was.current === true) toast(error)
          if (was.current !== false) setFailure({ playlistId: r.playlistId, error })
        }
        was.current = r.running
        setRun(r)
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
    async (playlistId: string, secondsAfter: number, startIndex?: number) => {
      epoch.current++
      try {
        const r = await playPlaylist(groupId, playlistId, 'a', { preview: true, secondsAfter, startIndex })
        if (live.current) {
          was.current = r.running
          setFailure(null)
          setRun(r)
        }
        await toProgram(groupId)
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
      if (live.current) {
        was.current = r.running
        setFailure(null)
        setRun(r)
      }
    } catch (e) {
      toast(`Could not stop the playlist: ${why(e)}`)
    }
  }, [groupId])

  const dismissFailure = useCallback(() => setFailure(null), [])

  return { run, active, play, stop, failure, dismissFailure }
}
