import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Playlist } from '../model'
import { actions, useData } from '../state/store'
import type { CardRowHooks } from './CardRows'
import type { PlaylistActions } from './chipMenus'
import { toast } from './overlays'
import { enabledFrom, NEW_PLAYLIST, nextAfterMove, nextAfterRemove, nowIndex, reconcileNext, stepNext } from './playlistTabLogic'
import type { PlayerId } from '../lib/replayApi'
import { usePlaylistRun } from './usePlaylistRun'

/** The open playlist of a group and its Next pointer (#10 part A). */
export interface PlaylistCtl {
  /** The group's playlists, in the order the API gives them. */
  playlists: Playlist[]
  /** The open playlist: the one kept for this group in this browser, else the first. Null only before the first load. */
  open: Playlist | null
  /** A position in the open playlist, or null (empty, or after the last entry). */
  next: number | null
  /** True while the backend is playing this playlist (the run's state is `running`). */
  isPlaying: (p: Playlist) => boolean
  /** The entry of the open playlist that plays now, from the run's `index`; null when the open playlist is not running. */
  now: number | null
  /** The run of the open playlist has ended by itself and holds the last frame. */
  finished: boolean
  /** How far into the playing entry the playhead is, ms at the entry's speed (also while paused or held); null without a run or a playhead. */
  elapsedMs: number | null
  /** Why the last run of the open playlist failed (the backend's words), until Play, Stop or opening another playlist; else null. */
  failed: string | null
  /** Play playlist: from the first entry, or from `startIndex` (a double-click on a row); the playlist goes to PGM. Toasts "The playlist is empty", or the backend's refusal. */
  play: (startIndex?: number) => void
  /** Stop: DELETE the run. */
  stop: () => Promise<void>
  /** Opens a playlist; refused with a toast while the open one is playing out. Answers whether it opened. */
  switchTo: (p: Playlist | string) => boolean
  setNext: (n: number | null) => void
  /** ↑ and ↓ on the Next line. */
  step: (by: -1 | 1) => void
  /** The entry at `from` lands above the entry that was at `target`; Next follows its entry. */
  moveAbove: (from: number, target: number) => void
  /** Takes the entry at `index` out; Next stays on its entry. */
  removeEntry: (index: number) => void
  /** Empties the open playlist. */
  clear: () => void
  /** For `CardRows` and the + box: the open playlist's Next pointer rules. */
  hooks: CardRowHooks
  /** The rename and delete flows of #2, for the chips and the Playlists box. Reads the newest playlists when it runs. */
  menus: PlaylistActions
}

/** The open playlist of a group: the one kept in this browser if it still exists, else the first. */
export const openOf = (playlists: Playlist[], openPlaylists: Record<string, string> | undefined, groupId: string): Playlist | null => playlists.find((p) => p.id === openPlaylists?.[groupId]) ?? playlists[0] ?? null

const ids = (p: Playlist | null) => (p ? p.items.map((i) => i.clipId) : [])

/**
 * `ensureOne`: a group always has at least one playlist, so a group that has none (made before playlists existed) gets
 * "New playlist" once the library has loaded. Only one hook of a page should ask for it. `run: false` leaves the backend's run alone (a second
 * controller that only wants the Next rules). `isPlaying` replaces the run's answer, for tests. `secondsAfter` (#11, seconds, one by default) goes to the backend with Play: it is held after the last entry's Out.
 */
export function usePlaylistCtl(groupId: string, { ensureOne = true, run: runs = true, isPlaying: playing, secondsAfter = 1, player = 'a', takes, runGroup }: { ensureOne?: boolean; run?: boolean; isPlaying?: (p: Playlist) => boolean; secondsAfter?: number; player?: PlayerId | null; takes?: boolean; runGroup?: string } = {}): PlaylistCtl {
  const { playlists: all, openPlaylists, library } = useData()
  const playlists = useMemo(() => all.filter((p) => p.groupId === groupId), [all, groupId])
  const open = openOf(playlists, openPlaylists, groupId)
  const [nexts, setNexts] = useState<Record<string, number | null>>({})
  const length = open?.items.length ?? 0
  const raw = open ? (open.id in nexts ? nexts[open.id]! : length ? 0 : null) : null
  // Next never rests on a skipped entry: it is the first one a run plays from there.
  const next = raw !== null && open ? enabledFrom(open.items, raw) : null

  // The newest values, for callbacks that outlive a render.
  const live = useRef({ open, next, raw, playlists })
  live.current = { open, next, raw, playlists }

  const made = useRef(false)
  useEffect(() => {
    if (!ensureOne || made.current || library.status !== 'ok' || playlists.length > 0) return
    made.current = true
    actions.createPlaylist(NEW_PLAYLIST, groupId, { autoPlay: true })
  }, [ensureOne, library.status, playlists.length, groupId])

  // Clips taken out of the open playlist from elsewhere: Next stays on its entry. The tab's own edits set `seen` first.
  const seen = useRef<{ id: string; clips: string[] } | null>(null)
  useEffect(() => {
    if (!open) {
      seen.current = null
      return
    }
    const clips = ids(open)
    const prev = seen.current
    seen.current = { id: open.id, clips }
    if (!prev || prev.id !== open.id || prev.clips.join('\n') === clips.join('\n')) return
    const cur = live.current.raw // before the clamp: the list has already shrunk
    const n = reconcileNext(prev.clips, clips, cur)
    if (n !== cur) setNexts((m) => ({ ...m, [open.id]: n }))
  })

  const setNext = useCallback((n: number | null) => {
    const o = live.current.open
    if (o) setNexts((m) => ({ ...m, [o.id]: n }))
  }, [])

  // The run is on a clip player of the selected screen's flow, which is cut to that flow's program (ADR-0013). `runGroup` addresses that flow (PRV's is the
  // replay's id with `-prv`); the playlists themselves stay the group's. `null`: no player (kept as a guard).
  const runCtl = usePlaylistRun(runGroup ?? groupId, runs, player ?? 'a', takes)
  const playerRef = useRef(player)
  playerRef.current = player
  // The clips of the open playlist as they were when Play was pressed: the runner's `index` is a position in that snapshot.
  const snapshot = useRef<{ playlistId: string; ids: string[] } | null>(null)
  const runRef = useRef(runCtl)
  runRef.current = runCtl
  const afterRef = useRef(secondsAfter)
  afterRef.current = secondsAfter
  const playingRef = useRef(playing)
  playingRef.current = playing
  const isPlaying = useCallback((p: Playlist) => playingRef.current?.(p) ?? (runRef.current.active && runRef.current.run?.playlistId === p.id), [])
  const state = runCtl.run?.playlistId === open?.id ? runCtl.run : null
  const now = open && state?.running ? nowIndex(state.index, ids(open), snapshot.current?.playlistId === open.id ? snapshot.current.ids : null) : null
  const finished = state?.state === 'finished'
  const elapsedMs = now !== null ? (state?.playhead?.entryElapsedMs ?? null) : null
  const failed = runCtl.failure && (!runCtl.failure.playlistId || runCtl.failure.playlistId === open?.id) ? runCtl.failure.error : null
  const nowRef = useRef(now)
  nowRef.current = now

  const play = useCallback((startIndex?: number) => {
    const o = live.current.open
    if (!o) return
    if (!o.items.length) return void toast('The playlist is empty')
    if (playerRef.current === null) return void toast('PRV has no clip player to play a playlist on.')
    const ids0 = ids(o)
    runRef.current.dismissFailure()
    // Earlier edits go to the server first: the runner reads the playlist from there.
    void actions
      .settled()
      .then(() => runRef.current.play(o.id, afterRef.current, startIndex))
      .then((started) => {
        if (started) snapshot.current = { playlistId: o.id, ids: ids0 }
      })
  }, [])
  const stop = useCallback(() => {
    runRef.current.dismissFailure()
    return runRef.current.stop()
  }, [])

  const switchTo = useCallback(
    (p: Playlist | string) => {
      const o = live.current.open
      const id = typeof p === 'string' ? p : p.id
      if (o && id === o.id) return false
      if (o && isPlaying(o)) {
        toast(`"${o.name}" is playing. Stop the playlist first.`)
        return false
      }
      runRef.current.dismissFailure()
      actions.openPlaylist(groupId, id)
      setNexts((m) => {
        const { [id]: _gone, ...rest } = m // opening starts at the first entry
        return rest
      })
      return true
    },
    [groupId, isPlaying],
  )

  const step = useCallback(
    (by: -1 | 1) => {
      const { open: o, next: n } = live.current
      if (o && o.items.length) setNext(stepNext(n, by, o.items.length, o.items))
    },
    [setNext],
  )

  const moveAbove = useCallback(
    (from: number, target: number) => {
      const { open: o, next: n } = live.current
      if (!o || !o.items[from] || target === from || target === from + 1) return
      const to = from < target ? target - 1 : target
      const clips = ids(o)
      const [x] = clips.splice(from, 1)
      clips.splice(to, 0, x!)
      seen.current = { id: o.id, clips }
      setNext(nextAfterMove(n, from, to, o.items.length))
      actions.moveItemAbove(o.id, from, target)
    },
    [setNext],
  )

  const removeEntry = useCallback(
    (index: number) => {
      const { open: o, next: n } = live.current
      if (!o || !o.items[index]) return
      if (nowRef.current === index) void runRef.current.stop() // the playing entry is gone: the run ends
      seen.current = { id: o.id, clips: ids(o).filter((_, i) => i !== index) }
      setNext(nextAfterRemove(n, index, o.items.length - 1))
      actions.removeItem(o.id, index)
    },
    [setNext],
  )

  const clear = useCallback(() => {
    const o = live.current.open
    if (!o) return
    if (isPlaying(o)) void runRef.current.stop()
    seen.current = { id: o.id, clips: [] }
    setNext(null)
    actions.clearItems(o.id)
  }, [setNext, isPlaying])

  const hooks = useMemo<CardRowHooks>(
    () => ({
      // The clip was put into a playlist from the card or the + box: an open playlist with no Next gets its first entry.
      onPlaylistJoin: (p) => {
        const { open: o, next: n } = live.current
        if (o && p.id === o.id && n === null) setNext(0)
      },
      // A clip was taken out of the playlist from the card or the + box: a run of that playlist ends.
      onPlaylistLeave: (p) => {
        if (isPlaying(p)) void runRef.current.stop()
      },
      // After a delete, the first playlist that is left opens when the open one was deleted.
      afterPlaylistDelete: (deleted, remaining) => {
        if (live.current.open?.id === deleted.id && remaining[0]) actions.openPlaylist(groupId, remaining[0].id)
      },
    }),
    [groupId, setNext, isPlaying],
  )

  const menus = useMemo<PlaylistActions>(
    () => ({
      playlists: () => live.current.playlists,
      isPlaying: (p) => isPlaying(p),
      updatePlaylist: actions.updatePlaylist,
      deletePlaylist: actions.deletePlaylist,
      afterDelete: hooks.afterPlaylistDelete,
    }),
    [isPlaying, hooks],
  )

  return { playlists, open, next, isPlaying, now, finished, elapsedMs, failed, play, stop, switchTo, setNext, step, moveAbove, removeEntry, clear, hooks, menus }
}
