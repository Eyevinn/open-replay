import { useCallback, useEffect, useRef, useState } from 'react'
import { pausePlaylist, playlistRun, playPlaylist, resumePlaylist, stopPlaylist, type PlayerId, type PlaylistRun } from '../lib/replayApi'
import { toast } from './overlays'
import { RUN_POLL_MS } from './playlistTabLogic'

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * The backend's run of a playlist on one of a flow's clip players (#10 part B): A, or B when that is already on the flow's program. The Studio does not chain entries: it starts, stops and reads the runner.
 */
export interface RunCtl {
  /** The last status the backend gave, or null before the first answer. */
  run: PlaylistRun | null
  /** A run is going (the runner's state is `running`). */
  active: boolean
  /**
   * PUT: from the first entry (or `startIndex`). It is cut to the flow's program, so it plays on that screen and the other is not touched. Refused (409, ...) with the backend's message as a toast; answers whether it started.
   */
  play: (playlistId: string, secondsAfter: number, startIndex?: number) => Promise<boolean>
  /** DELETE: ends the run. */
  stop: () => Promise<void>
  /** POST pause: holds the playing entry. A refusal (409: the run ended meanwhile) re-reads the run and shows nothing. */
  pause: () => Promise<void>
  /** POST resume: plays on from where it was held. A refusal re-reads the run like `pause`. */
  resume: () => Promise<void>
  /** The run ended in `failed` and nobody has dismissed it: the playlist and the backend's words. */
  failure: { playlistId?: string; error: string } | null
  /** Takes the failed note away (Play, Stop and opening another playlist do). */
  dismissFailure: () => void
  /**
   * The entries (`playlistId:entryId`) a run was already on when this page came to it: opening, reconnecting, or after reads that failed. The page
   * did not see them start, so it only reads the shared speed for them (#307). Whoever follows the entries clears it.
   */
  joined: Set<string>
}

const entryMark = (playlistId: string, entryId: string) => `${playlistId}:${entryId}`

const FAILED_TEXT = 'The playlist run failed.'

/** What the replay's shared socket adds to the run (ADR-0025). */
export interface RunFollow {
  /** Changes when the run watched changes on the shared socket, and with each snapshot: the run is read again. Undefined while the socket is down. */
  changed?: string
  /** The shared state has a run here: it is read every `RUN_POLL_MS` even when the last answer said otherwise. */
  active?: boolean
  /** Where Play starts a run, when that is not where the run is watched. */
  playOn?: { groupId: string; player: PlayerId }
  /** A Play of this page started a run. */
  onPlayed?: () => void
  /** The shared socket's last snapshot: its number, and the runs it showed, which were going before the page heard of them. */
  snapshot?: { n: number; runs: readonly { playlistId: string; entryId: string | null }[] }
}

/**
 * Reads the run once on mount (a run started earlier carries on) and again every `RUN_POLL_MS` while one is going; the
 * timer is cleared when the run ends and on unmount. `enabled: false` asks nothing. A run started or changed elsewhere is read when `follow` says so.
 */
export function usePlaylistRun(groupId: string, enabled = true, player: PlayerId = 'a', takes: boolean = player === 'a', follow: RunFollow = {}): RunCtl {
  // One status per player. A flow has one clip player, so this is one entry: PGM and PRV each have their own flow and their own run (ADR-0013).
  const [runs, setRuns] = useState<Record<PlayerId, PlaylistRun | null>>({ a: null })
  const [failures, setFailures] = useState<Record<PlayerId, RunCtl['failure']>>({ a: null })
  const run = runs[player]
  const failure = failures[player]
  // `running` of the last answer taken, per player; undefined before the first.
  const was = useRef<Record<PlayerId, boolean | undefined>>({ a: undefined })
  const joined = useRef(new Set<string>())
  // True until the first answer, and again after a read that failed: what a run is on then may have started unseen.
  const unseen = useRef(true)
  /** An answer to a Play or a Stop: it is the status, and any failed note is gone. */
  const answered = (p: PlayerId, r: PlaylistRun) => {
    unseen.current = false
    was.current[p] = r.running
    setFailures((f) => ({ ...f, [p]: null }))
    setRuns((m) => ({ ...m, [p]: r }))
  }
  // A poll that started before a Play or Stop must not overwrite its answer.
  const epoch = useRef(0)
  // Two reads can be on their way at once: one asked earlier must not overwrite the answer to a later one.
  const asked = useRef(0)
  const taken = useRef(0)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const read = useCallback(() => {
    const at = epoch.current
    const n = ++asked.current
    playlistRun(groupId, player).then(
      (r) => {
        if (!live.current || at !== epoch.current || n < taken.current || !r) return
        taken.current = n
        if (unseen.current && r.running && r.playlistId && r.entryId) joined.current.add(entryMark(r.playlistId, r.entryId))
        unseen.current = false
        if (r.running) setFailures((f) => ({ ...f, [player]: null })) // a run started since, here or elsewhere
        const error = r.error || FAILED_TEXT
        if (r.state === 'failed') {
          // Running then failed: tell it once (polling stops with it). Failed on the first read: show the note only.
          if (was.current[player] === true) toast(error)
          if (was.current[player] !== false) setFailures((f) => ({ ...f, [player]: { playlistId: r.playlistId, error } }))
        }
        was.current[player] = r.running
        setRuns((m) => ({ ...m, [player]: r }))
      },
      () => {
        unseen.current = true // not answering is not a run
      },
    )
  }, [groupId, player])

  // Another screen's run: what was seen of the one before says nothing about it, and its answers still on the way are not taken.
  useEffect(() => {
    epoch.current++
    was.current[player] = undefined
  }, [groupId, player])

  // Read again when the player changes: the run on the other player may have moved on meanwhile.
  useEffect(() => {
    if (enabled) read()
  }, [enabled, read])

  const { changed, playOn, onPlayed, snapshot } = follow
  // Before the read that the snapshot asks for is answered.
  useEffect(() => {
    for (const r of snapshot?.runs ?? []) if (r.entryId) joined.current.add(entryMark(r.playlistId, r.entryId))
  }, [snapshot?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (enabled && changed !== undefined) read()
  }, [changed]) // eslint-disable-line react-hooks/exhaustive-deps

  const active = run?.running === true || follow.active === true
  useEffect(() => {
    if (!enabled || !active) return
    const t = setInterval(read, RUN_POLL_MS)
    return () => clearInterval(t)
  }, [enabled, active, read])

  const playGroup = playOn?.groupId ?? groupId
  const playPlayer = playOn?.player ?? player
  const play = useCallback(
    async (playlistId: string, secondsAfter: number, startIndex?: number) => {
      epoch.current++
      joined.current.clear() // this page starts it: it sees every entry start
      try {
        // With `takes` the player is cut to the flow's program by the backend. The page always passes it.
        const r = await playPlaylist(playGroup, playlistId, playPlayer, { program: takes, secondsAfter, startIndex })
        if (live.current) {
          epoch.current++ // a read asked while the PUT was out is older than its answer
          answered(playPlayer, r)
          onPlayed?.()
        }
        return true
      } catch (e) {
        toast(why(e)) // a 409 carries the backend's own words, e.g. that Strom's clip queue is not there yet
        return false
      }
    },
    [playGroup, playPlayer, takes, onPlayed],
  )

  const stop = useCallback(async () => {
    epoch.current++
    try {
      const r = await stopPlaylist(groupId, player)
      if (live.current) answered(player, r)
    } catch (e) {
      toast(`Could not stop the playlist: ${why(e)}`)
    }
  }, [groupId, player])

  // Pause and resume go to the player the run is on. A refusal means the run is not in the state the button showed: read it again, no toast.
  const transport = useCallback(
    async (call: typeof pausePlaylist) => {
      epoch.current++
      try {
        const r = await call(groupId, player)
        if (live.current) answered(player, r)
      } catch {
        read()
      }
    },
    [groupId, player, read],
  )
  const pause = useCallback(() => transport(pausePlaylist), [transport])
  const resume = useCallback(() => transport(resumePlaylist), [transport])

  const dismissFailure = useCallback(() => setFailures((f) => ({ ...f, [player]: null })), [player])

  return { run, active: run?.running === true, play, stop, pause, resume, failure, dismissFailure, joined: joined.current }
}
