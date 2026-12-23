import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Playlist, PlaylistItem } from '../model'
import { actions, useData } from '../state/store'
import type { CardRowHooks } from './CardRows'
import type { PlaylistActions } from './chipMenus'
import { toast } from './overlays'
import { enabledFrom, nextAfterMove, nextAfterRemove, nextPlaylistName, playingIndex, reconcileNext, stepNext } from './playlistTabLogic'
import type { PlayerId } from '../lib/replayApi'
import { registerNextSource, takeRestoredNext } from '../lib/signinState'
import type { Screen, Side } from '../lib/replayShared/state'
import { usePlaylistRun, type RunFollow } from './usePlaylistRun'

/** What the replay's shared state says about the runs (ADR-0025). */
export interface SharedRuns extends Pick<RunFollow, 'changed' | 'active' | 'onPlayed' | 'snapshot'> {
  /** Where the run is read, stopped and paused: the screen the page follows, which need not be the selected one. */
  watch: { groupId: string; player: PlayerId }
  /** The playlists with a run on either screen. */
  playing: string[]
  /** The screen of the run watched, when the shared state has it. */
  screen?: Screen
  /** The group that screen holds, by the shared state. */
  side?: Side
}

/** The open playlist of a group and its Next pointer (#10 part A). */
export interface PlaylistCtl {
  /** The group's playlists, in the order the API gives them. */
  playlists: Playlist[]
  /** The open playlist: the one kept for this group in this browser, else the first. Null only before the first load. */
  open: Playlist | null
  /** A position in the open playlist, or null (empty, or after the last entry). */
  next: number | null
  /** The screen the run is on, when the replay's shared state says. */
  runScreen?: Screen
  /** The group the run is on, when the replay's shared state says. It keeps it through a Take. */
  runSide?: Side
  /** The entries the run was already on when this page came to it (`RunCtl.joined`). */
  joined?: Set<string>
  /** True while the backend is playing this playlist: the run read here, or one on either screen by the shared state. */
  isPlaying: (p: Playlist) => boolean
  /** The playlist the run is on, open or not; null without a run. The tabs mark it and the strip offers Show and Stop while another one is open. */
  playing: Playlist | null
  /** The entry of `playing` that plays now (by `entryId`), whichever playlist is open; null when nothing plays. For the speed fader, the run's screen and the Output panel. */
  runNow: number | null
  /** The entry of the open playlist that plays now, found by the run's `entryId` so a reorder does not lose it; null when the open playlist is not running. */
  now: number | null
  /** The run is paused (the playing entry stays marked, its progress stops). */
  paused: boolean
  /** The runner's state for the open playlist while it is running, paused or held; null otherwise. The row's Pause / Resume button shows for `running` and `paused` only. */
  runState: 'running' | 'paused' | 'held' | null
  /** The `entryId`s that have been the playing entry in this pass of this run. A row above the playing one is "played" if it is in here, else "passed". Cleared by Stop, a restart and, with loop, a new pass. */
  seen: ReadonlySet<string>
  /** The run of the open playlist has ended by itself and holds the last frame. */
  finished: boolean
  /** How far into the playing entry the playhead is, ms at the entry's speed (also while paused or held); null without a run or a playhead. */
  elapsedMs: number | null
  /** Why the last run of the open playlist failed (the backend's words), until Play or Stop (viewing another playlist leaves it); else null. */
  failed: string | null
  /** Play playlist: from the first entry, or from `startIndex` (a double-click on a row); the playlist goes to PGM. Toasts "The playlist is empty", or the backend's refusal. */
  play: (startIndex?: number) => void
  /** Stop: DELETE the run. */
  stop: () => Promise<void>
  /** Pause the playing entry (the run's own player). */
  pause: () => Promise<void>
  /** Resume a paused run. */
  resume: () => Promise<void>
  /** Opens a playlist (also while another one plays: the run goes on). Answers whether it opened; false for the one already open. */
  switchTo: (p: Playlist | string) => boolean
  setNext: (n: number | null) => void
  /** ↑ and ↓ on the Next line. */
  step: (by: -1 | 1) => void
  /** The entry at `from` lands above the entry that was at `target`; Next follows its entry. */
  moveAbove: (from: number, target: number) => void
  /** Takes the entry at `index` out; Next stays on its entry. The playing entry is refused (nothing happens); any other leaves the run going (ADR-0016). */
  removeEntry: (index: number) => void
  /** Undo of `removeEntry`: the same entry (its `entryId`, speed and skip state) goes back at `index`, and Next is where it was (`next`, as it was before the removal). */
  restoreEntry: (index: number, item: PlaylistItem, next: number | null) => void
  /** A copy of the entry at `index` goes right below it, or at the end with `atEnd` (#300). The caller moves Next. */
  duplicateEntry: (index: number, atEnd: boolean) => void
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
 * "Playlist 1" once the library has loaded. Only one hook of a page should ask for it. `run: false` leaves the backend's run alone (a second
 * controller that only wants the Next rules). `isPlaying` replaces the run's answer, for tests. `secondsAfter` (#11, seconds, one by default) goes to the backend with Play: it is held after the last entry's Out.
 */
export function usePlaylistCtl(groupId: string, { ensureOne = true, run: runs = true, isPlaying: playing, secondsAfter = 1, player = 'a', takes, runGroup, shared }: { ensureOne?: boolean; run?: boolean; isPlaying?: (p: Playlist) => boolean; secondsAfter?: number; player?: PlayerId | null; takes?: boolean; runGroup?: string; shared?: SharedRuns } = {}): PlaylistCtl {
  const { playlists: all, openPlaylists, library } = useData()
  const playlists = useMemo(() => all.filter((p) => p.groupId === groupId), [all, groupId])
  const open = openOf(playlists, openPlaylists, groupId)
  const [nexts, setNexts] = useState<Record<string, number | null>>({})
  const length = open?.items.length ?? 0
  const raw = open ? (open.id in nexts ? nexts[open.id]! : length ? 0 : null) : null
  // Next never rests on a skipped entry: it is the first one a run plays from there.
  const next = raw !== null && open ? enabledFrom(open.items, raw) : null

  // The newest values, for callbacks that outlive a render.
  const live = useRef({ open, next, raw, playlists, nexts })
  live.current = { open, next, raw, playlists, nexts }

  const made = useRef(false)
  useEffect(() => {
    if (!ensureOne || made.current || library.status !== 'ok' || playlists.length > 0) return
    made.current = true
    actions.createPlaylist(nextPlaylistName([]), groupId, { autoPlay: true })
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

  // Before the page goes through the sign-in, the Next positions are saved (the ones set so far); after it, the open playlist starts from its saved one.
  useEffect(() => registerNextSource(() => {
    const { open: o, nexts: set } = live.current
    return o && o.id in set ? { [o.id]: set[o.id] ?? null } : {}
  }), [])
  const openId = open?.id
  useEffect(() => {
    if (!openId) return
    const n = takeRestoredNext(openId)
    if (n === undefined) return
    const items = live.current.open?.items.length ?? 0
    if (n === null || n < items) setNexts((m) => (openId in m ? m : { ...m, [openId]: n }))
  }, [openId])

  const setNext = useCallback((n: number | null) => {
    const o = live.current.open
    if (o) setNexts((m) => ({ ...m, [o.id]: n }))
  }, [])

  // The run is on a clip player of the selected screen's flow, which is cut to that flow's program (ADR-0013). `runGroup` addresses that flow (PRV's is the
  // replay's id with `-prv`); the playlists themselves stay the group's. `null`: no player (kept as a guard).
  const own = { groupId: runGroup ?? groupId, player: player ?? ('a' as const) }
  const runCtl = usePlaylistRun(shared?.watch.groupId ?? own.groupId, runs, shared?.watch.player ?? own.player, takes, { changed: shared?.changed, active: shared?.active, onPlayed: shared?.onPlayed, snapshot: shared?.snapshot, playOn: own })
  const sharedRef = useRef(shared)
  sharedRef.current = shared
  const playerRef = useRef(player)
  playerRef.current = player
  const runRef = useRef(runCtl)
  runRef.current = runCtl
  const afterRef = useRef(secondsAfter)
  afterRef.current = secondsAfter
  const playingRef = useRef(playing)
  playingRef.current = playing
  const isPlaying = useCallback((p: Playlist) => playingRef.current?.(p) ?? ((runRef.current.active && runRef.current.run?.playlistId === p.id) || (sharedRef.current?.playing.includes(p.id) ?? false)), [])
  const state = runCtl.run?.playlistId === open?.id ? runCtl.run : null
  // The playlist the run is on, which need not be the open one (opening another playlist leaves the run alone).
  const playingPl = playlists.find((p) => isPlaying(p)) ?? null
  const runState0 = playingPl && runCtl.run?.playlistId === playingPl.id && runCtl.run.running ? runCtl.run : null
  const runNow = playingPl && runState0 ? playingIndex(playingPl.items, runState0) : null
  const now = open && state?.running ? playingIndex(open.items, state) : null
  const paused = now !== null && state?.state === 'paused'
  const runState = now !== null && (state?.state === 'running' || state?.state === 'paused' || state?.state === 'held') ? state.state : null
  // Which entries have played in this pass, for the "played" and "passed" rows. Worked out here from the run's reports (the run reports only the playing entry), so it
  // does not survive a reload. Updated while rendering so a row never shows "passed" for a frame before it shows "played".
  const [seenState, setSeenState] = useState<{ round: number; ids: string[] }>({ round: 0, ids: [] })
  const nowId = now !== null ? (open?.items[now]?.entryId ?? null) : null
  const round = state?.round ?? 0
  let seenNow = seenState
  if (nowId === null) {
    if (seenState.ids.length) seenNow = { round: 0, ids: [] } // Stop, a finished run or another playlist: nothing is kept
  } else if (seenState.round !== round) seenNow = { round, ids: [nowId] } // a new pass
  else if (!seenState.ids.includes(nowId)) seenNow = { round, ids: [...seenState.ids, nowId] }
  if (seenNow !== seenState) setSeenState(seenNow)
  const playedIds = useMemo<ReadonlySet<string>>(() => new Set(seenNow.ids), [seenNow])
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
    const other = live.current.playlists.find((p) => p.id !== o.id && isPlaying(p))
    if (other) return void toast(`"${other.name}" is playing. Stop it first.`) // one playlist runs on a replay at a time
    runRef.current.dismissFailure()
    // Earlier edits go to the server first: the runner reads the playlist from there.
    void actions
      .settled()
      .then(() => runRef.current.play(o.id, afterRef.current, startIndex))
      .then((started) => {
        if (started) setSeenState({ round: 0, ids: [] }) // from the top (or the picked row): nothing of an earlier run is kept
      })
  }, [isPlaying])
  const stop = useCallback(() => {
    runRef.current.dismissFailure()
    return runRef.current.stop()
  }, [])

  const pause = useCallback(() => runRef.current.pause(), [])
  const resume = useCallback(() => runRef.current.resume(), [])

  const switchTo = useCallback(
    (p: Playlist | string) => {
      const o = live.current.open
      const id = typeof p === 'string' ? p : p.id
      if (o && id === o.id) return false
      // A failed run's note belongs to its playlist and survives viewing another one; a note with no playlist cannot be scoped and goes.
      if (!runRef.current.failure?.playlistId) runRef.current.dismissFailure()
      actions.openPlaylist(groupId, id)
      const target = live.current.playlists.find((x) => x.id === id)
      if (!(target && isPlaying(target))) {
        // Opening starts at the first entry, except for the playing playlist: its Next stays where it is.
        setNexts((m) => {
          const { [id]: _gone, ...rest } = m
          return rest
        })
      }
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
      if (nowRef.current === index) return // the playing entry stays: the backend would refuse the save (ADR-0016)
      seen.current = { id: o.id, clips: ids(o).filter((_, i) => i !== index) }
      setNext(nextAfterRemove(n, index, o.items.length - 1))
      actions.removeItem(o.id, index)
    },
    [setNext],
  )

  const restoreEntry = useCallback(
    (index: number, item: PlaylistItem, nextBefore: number | null) => {
      const o = live.current.open
      if (!o) return
      const clips = ids(o)
      clips.splice(Math.min(index, clips.length), 0, item.clipId)
      seen.current = { id: o.id, clips }
      setNext(nextBefore)
      actions.restoreItem(o.id, index, item)
    },
    [setNext],
  )

  const duplicateEntry = useCallback((index: number, atEnd: boolean) => {
    const o = live.current.open
    if (!o || !o.items[index]) return
    const clips = ids(o)
    clips.splice(atEnd ? clips.length : index + 1, 0, o.items[index]!.clipId)
    seen.current = { id: o.id, clips }
    void actions.duplicateItem(o.id, index, atEnd)
  }, [])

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
      // A clip was taken out of the playlist from the card or the + box. A run goes on: the backend refuses a save that drops the playing entry, and takes any other (ADR-0016).
      onPlaylistLeave: () => undefined,
      // After a delete, the first playlist that is left opens when the open one was deleted.
      openPlaylist: (id) => switchTo(id),
      afterPlaylistDelete: (deleted, remaining) => {
        if (live.current.open?.id === deleted.id && remaining[0]) actions.openPlaylist(groupId, remaining[0].id)
      },
    }),
    [groupId, setNext, switchTo],
  )

  const menus = useMemo<PlaylistActions>(
    () => ({
      playlists: () => live.current.playlists,
      isPlaying: (p) => isPlaying(p),
      updatePlaylist: actions.updatePlaylist,
      deletePlaylist: actions.deletePlaylist,
      copyPlaylist: actions.copyPlaylist,
      open: (id) => switchTo(id),
      afterDelete: hooks.afterPlaylistDelete,
    }),
    [isPlaying, hooks],
  )

  return { playlists, open, next, runScreen: shared?.screen, runSide: shared?.side, joined: runCtl.joined, isPlaying, playing: playingPl, runNow, now, paused, runState, seen: playedIds, finished, elapsedMs, failed, play, stop, pause, resume, switchTo, setNext, step, moveAbove, removeEntry, restoreEntry, duplicateEntry, clear, hooks, menus }
}
