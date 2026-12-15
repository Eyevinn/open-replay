import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { Clip, Playlist } from '../model'
import { actions, loadLibrary, useData } from '../state/store'
import { createTagStore, openTagMenu, type TagStore } from './chipMenus'
import { CardRows, type CardRowHooks } from './CardRows'
import { fitChips } from './fitChips'
import { RpIcon, ask, modal, toast } from './overlays'
import { RowName } from './RowName'
import { PlaylistTab } from './PlaylistTab'
import type { PlaylistCtl } from './usePlaylistCtl'
import { usePlaylistCtl } from './usePlaylistCtl'
import { isCued, mmss } from './quickLogic'
import { barTimes, clipMs, filterClips, liveFilter, loadTab, orderTags, playlistNamesOf, savedSpeed, saveTab, sortClips, type ClipRun, type SideTab } from './clipsTabLogic'
import type { CardCtl } from './useCardClip'
import type { ViewMode } from './viewerPrefs'
import type { ReplayView } from '../lib/replayV3/types'
import type { ClippingCtl } from './useClipping'
import { AngleMenu } from './AngleMenu'
import { SpeedMenu } from './SpeedMenu'
import { nextCamera, type CameraChoice } from './angleMenuLogic'
import { usePageKeys } from './pageKeys'
import { MarksTab } from './MarksTab'
import type { MarksCtl } from './useMarks'
import { TimesFooter } from './TimesFooter'
import './clipsTab.css'

/** What the Clips tab needs of PRV (#42): load a clip there, and which clip is there (a deleted clip leaves it). */
export interface PrvLoad {
  /** Double-click: puts the clip on clip player B, cued and paused, and makes PRV active (or tells it is hidden). */
  load: (clip: Clip) => Promise<void>
  /** The clip on PRV, or null. */
  open: Clip | null
  /** Ends the clip on PRV without a pause. */
  leave: () => void
}

export interface ClipsTabProps {
  groupId: string
  /** The camera's display name for a row's second line. */
  cameraName: (streamId: string) => string | undefined
  /** The group's cameras in their key order: the angle menu lists them (#57). Without them the camera is plain text. */
  cameras?: CameraChoice[]
  /** The Last clip card (#8): its clip is the selected row. */
  card: CardCtl
  /** The group's tag list, shared with the Last clip card so a tag made on one shows on the other (default: one for this group). */
  tagStore?: TagStore
  /** The playlist run's hooks (#10), for the + box: stop the open playlist's run, the Next pointer rules. None does anything yet. */
  hooks?: CardRowHooks
  /** The open playlist and its Next pointer (#10), shared with `hooks`. Without it the tab keeps its own. */
  playlist?: PlaylistCtl
  /** Told which tab shows, at first and at every change (#11: the Output panel edits the open playlist's end action while the Playlist tab shows). */
  onTab?: (t: SideTab) => void
}

/** How long an armed Delete button waits for its second click. */
const ARM_MS = 3000
const NO_HOOKS: CardRowHooks = {}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The panel's tab row and body (#9): Clips and Playlist and the Playlist tab (#10). */
const NO_CAMERAS: CameraChoice[] = []

export function SidePanel({ client, clipping, speed, setSpeed, groupId, cameraName, cameras = NO_CAMERAS, card, tagStore, hooks = NO_HOOKS, playlist, onTab, prv, mode = 'both', cue, playOn, cuedView, marks, marksTab = false, run = null, stopRun }: ClipsTabProps & { marks?: MarksCtl; marksTab?: boolean; client: ReplayV3Client; clipping: ClippingCtl; speed: number; setSpeed: (f: number) => void; prv?: PrvLoad; mode?: ViewMode; cue?: (clip: Clip, o?: { fromPlaylist?: boolean }) => Promise<void> | void; playOn?: (clip: Clip) => Promise<boolean> | boolean; cuedView?: ReplayView; run?: ClipRun | null; stopRun?: (screen: 'pgm' | 'prv') => Promise<void> | void }) {
  const [kept, setTab] = useState<SideTab>(loadTab)
  // The Marks tab (#64) is there only while its switch is on; off, a kept `marks` shows Clips.
  const marksOn = marksTab && marks !== undefined
  const tab: SideTab = kept === 'marks' && !marksOn ? 'clips' : kept
  useEffect(() => {
    if (tab !== kept) saveTab(tab)
  }, [tab, kept])
  useEffect(() => onTab?.(tab), [tab, onTab])
  const open = (t: SideTab) => {
    setTab(t)
    saveTab(t)
  }
  // A clip saved while another tab shows: the Clips tab button flashes once (#152). `card.flash` is this window's own count, so a popped-out Library never flashes.
  const tClips = useRef<HTMLButtonElement>(null)
  const seenFlash = useRef(card.flash)
  useEffect(() => {
    if (card.flash === seenFlash.current) return
    seenFlash.current = card.flash
    const el = tClips.current
    if (!el || tab === 'clips') return
    el.classList.remove('flash')
    void el.offsetWidth
    el.classList.add('flash')
  }, [card.flash, tab])
  const { playlists } = useData()
  const own = usePlaylistCtl(groupId, { ensureOne: !playlist, run: !playlist })
  const ctl = playlist ?? own
  // Without a shared controller the tab's own Next rules run beside the caller's hooks.
  const wired = useMemo<CardRowHooks>(
    () =>
      playlist
        ? hooks
        : {
            ...hooks,
            onPlaylistJoin: (p) => (hooks.onPlaylistJoin?.(p), own.hooks.onPlaylistJoin?.(p)),
            onPlaylistLeave: (p) => (hooks.onPlaylistLeave?.(p), own.hooks.onPlaylistLeave?.(p)),
            afterPlaylistDelete: (d, r) => (hooks.afterPlaylistDelete?.(d, r), own.hooks.afterPlaylistDelete?.(d, r)),
          },
    [playlist, hooks, own.hooks],
  )
  const tags = useMemo(() => tagStore ?? createTagStore(groupId), [tagStore, groupId])
  // The filter lives here, so it survives a switch to the Playlist tab and back.
  const [filter, setFilter] = useState<string | null>(null)
  useEffect(
    () =>
      tags.onEdit?.((e) => {
        // The filter follows a rename and drops to All when its tag is deleted. The server rewrote the clips' tags, so read them again.
        if (e.kind === 'rename') setFilter((f) => (f === e.from ? e.to : f))
        else setFilter((f) => (f === e.name ? null : f))
        void tags.settled().then(() => loadLibrary())
      }),
    [tags],
  )
  return (
    <div className="side">
      <div className="tabs">
        <button type="button" id="tClips" ref={tClips} className={`t${tab === 'clips' ? ' on' : ''}`} onClick={() => open('clips')}>
          <RpIcon name="film" /> Clips
        </button>
        <button type="button" id="tPl" className={`t${tab === 'playlist' ? ' on' : ''}`} onClick={() => open('playlist')}>
          <RpIcon name="grid" /> Playlist
        </button>
        {marksOn && (
          <button type="button" id="tMarks" className={`t${tab === 'marks' ? ' on' : ''}`} onClick={() => open('marks')}>
            <RpIcon name="flag" /> Marks
          </button>
        )}
      </div>
      <div id="sideBody" className="sidebody">
        {tab === 'clips' && <ClipList client={client} clipping={clipping} prv={prv} playOn={playOn} mode={mode} speed={speed} setSpeed={setSpeed} groupId={groupId} cameraName={cameraName} cameras={cameras} card={card} tags={tags} hooks={wired} filter={filter} setFilter={setFilter} playlists={playlists} run={run} stopRun={stopRun} cue={cue} cuedView={cuedView} />}
        {tab === 'marks' && marks && <MarksTab marks={marks} />}
        {tab === 'playlist' && <PlaylistTab client={client} clipping={clipping} groupId={groupId} cameraName={cameraName} cameras={cameras} card={card} ctl={ctl} cue={cue} cuedView={cuedView} prv={prv} />}
      </div>
    </div>
  )
}

function ClipList({ run = null, stopRun, client, clipping, prv, playOn, mode, speed, setSpeed, groupId, cameraName, cameras = NO_CAMERAS, card, tags, hooks, filter, setFilter, playlists, cue, cuedView }: Omit<ClipsTabProps, 'tagStore' | 'hooks'> & { cue?: (clip: Clip, o?: { fromPlaylist?: boolean }) => Promise<void> | void; cuedView?: ReplayView; run?: ClipRun | null; stopRun?: (screen: 'pgm' | 'prv') => Promise<void> | void; client: Pick<ReplayV3Client, 'send'>; clipping: ClippingCtl; prv?: PrvLoad; playOn?: (clip: Clip) => Promise<boolean> | boolean; mode: ViewMode; speed: number; setSpeed: (f: number) => void; playlists: Playlist[]; tags: TagStore; hooks: CardRowHooks; filter: string | null; setFilter: (t: string | null) => void }) {
  const tagDocs = useSyncExternalStore(tags.subscribe, tags.tags)
  const ordered = useMemo(() => orderTags(tagDocs), [tagDocs])
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let live = true
    const done = () => live && setLoaded(true)
    tags.refresh().then(done, done)
    return () => {
      live = false
    }
  }, [tags])
  // An active tag that is gone (deleted, or renamed away elsewhere) drops the filter. Not before the list has loaded.
  const active = liveFilter(filter, ordered.map((t) => t.name))
  useEffect(() => {
    if (loaded && filter !== null && active === null) setFilter(null)
  }, [loaded, filter, active, setFilter])

  const [editing, setEditing] = useState<string | null>(null)
  // While a name field is open the list is not redrawn: it keeps the rows it had when the field opened.
  const frozen = useRef<Clip[] | null>(null)
  const live = filterClips(sortClips(clipping.clips), active)
  if (editing === null) frozen.current = null
  else frozen.current ??= live
  const rows = frozen.current ?? live
  const selected = card.clip?.id ?? null
  const times = barTimes(run, clipping.clips.find((c) => c.id === selected) ?? null) // the playing clip's, else the selected clip's (#60)

  // The selected clip, even when a tag filter hides its row: Cue acts on it all the same.
  const selClip = selected === null ? null : (clipping.clips.find((c) => c.id === selected) ?? null)
  // Same as the Last clip card's Cue was: select the clip, then cue it where the operator works (the page's `cue`), else on the cameras' player.
  const cueSelected = () => {
    if (!selClip) return
    card.pick(selClip.id)
    void (cue ? Promise.resolve(cue(selClip)) : clipping.openClip(selClip).then(() => toast(`Cued ${selClip.name}. Space rolls it.`)))
  }
  const cued = !!selClip && !!cuedView && isCued(cuedView, selClip)

  // One click only selects. A double-click loads the clip in PRV. Play follows the selected screen when both are on view and goes to PGM's
  // clip player, cut to program, otherwise (ADR-0013); on a replay without clip players it plays through the cameras' timeline.
  const select = (c: Clip) => card.pick(c.id)
  const play = async (c: Clip) => {
    select(c)
    // On PGM's clip player, cut to program. The cameras' group is left alone.
    if (playOn && (await playOn(c))) return
    if (mode === 'prv') toast(`Playing ${c.name} on PGM`)
    await clipping.openClip(c)
    // The clip's saved speed, not the fader's; the fader moves to it (ADR-0015).
    const saved = savedSpeed(c)
    setSpeed(saved)
    try {
      await client.send({ cmd: 'play', speed: saved })
    } catch (e) {
      toast(`Could not send: ${why(e)}`)
    }
  }
  // Delete takes two clicks on the bin, no dialog: the first arms that row's button (it grows into "Delete"), the second deletes.
  // One row is armed at a time; it disarms after 3 s, on a click elsewhere and on Esc.
  const [armed, setArmed] = useState<string | null>(null)
  useEffect(() => {
    if (armed === null) return
    const t = setTimeout(() => setArmed(null), ARM_MS)
    const away = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.btns [data-a="del"].armed')) setArmed(null)
    }
    document.addEventListener('mousedown', away)
    return () => {
      clearTimeout(t)
      document.removeEventListener('mousedown', away)
    }
  }, [armed])
  const del = (c: Clip) => {
    if (armed !== c.id) return setArmed(c.id)
    setArmed(null)
    if (clipping.open?.id === c.id) clipping.leave()
    if (prv?.open?.id === c.id) prv.leave()
    actions.deleteClip(c.id)
    void tags.refresh().catch(() => {}) // the counts change
  }

  // `+ Add another angle`: a new clip of the same moment from the next camera. Its row is selected and scrolled into view once it is drawn.
  const [reveal, setReveal] = useState<string | null>(null)
  useEffect(() => {
    if (reveal === null) return
    const row = [...document.querySelectorAll<HTMLElement>('.rp .a-pl .crow')].find((r) => r.dataset.clip === reveal)
    if (!row) return
    row.scrollIntoView?.({ block: 'nearest' })
    setReveal(null)
  }, [reveal, rows])
  const addAngle = (c: Clip) => {
    const to = nextCamera(cameras, c.streamId)
    const made = to && actions.addClipAngle(c.id, to.streamId)
    if (!to || !made) return
    card.pick(made.clip.id)
    setReveal(made.clip.id)
    made.saved.then(
      (saved) => toast(`Saved ${saved.name} from ${to.label}`),
      (e: unknown) => toast(`Could not add the angle: ${why(e)}`),
    )
  }

  // The + panel (#51) and Open all (#52). Without Open all one panel is open at a time; with it every row's is, and each row's + toggles only itself.
  // Panels that are sliding shut are kept until their animation ends. A panel is gone with its row (deleted, or filtered out).
  const [panel, setPanel] = useState<{ open: string[]; closing: string[]; all: boolean }>({ open: [], closing: [], all: false })
  const reduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const ids = rows.map((r) => r.id)
  const openIds = panel.open.filter((id) => ids.includes(id))
  const closingIds = panel.closing.filter((id) => ids.includes(id) && !openIds.includes(id))
  const isOpen = (id: string) => openIds.includes(id)
  // Open all shows as on while at least one row is open under it; closing every row by hand ends it.
  const allOn = panel.all && openIds.length > 0
  const shut = (closing: string[], gone: string[]) => (reduced() ? closing.filter((id) => !gone.includes(id)) : [...new Set([...closing, ...gone])])
  const togglePanel = (c: Clip) =>
    setPanel((p) => {
      const open = p.open.filter((id) => ids.includes(id))
      const on = p.all && open.length > 0
      if (open.includes(c.id)) {
        const left = open.filter((id) => id !== c.id)
        return { open: left, closing: shut(p.closing, [c.id]), all: on && left.length > 0 } // the same + again: slides shut
      }
      if (on) return { open: [...open, c.id], closing: p.closing.filter((id) => id !== c.id), all: true } // Open all: the others stay as they are; a panel still shutting opens again at once
      return { open: [c.id], closing: shut([], open), all: false } // one at a time: at most the one just left is shutting
    })
  const closePanel = () => setPanel((p) => ({ open: [], closing: shut(p.closing, p.open.filter((id) => ids.includes(id))), all: false }))
  const toggleAll = () =>
    setPanel((p) => {
      const open = p.open.filter((id) => ids.includes(id))
      if (p.all && open.length > 0) return { open: [], closing: shut(p.closing, open), all: false }
      return { open: ids, closing: p.closing.filter((id) => !ids.includes(id)), all: true }
    })
  const goneClosing = (id: string) => setPanel((p) => (p.closing.includes(id) ? { ...p, closing: p.closing.filter((x) => x !== id) } : p))
  // The panel that opened alone is scrolled into view; Open all leaves the scroll where it is.
  const lone = openIds.length === 1 ? (openIds[0] ?? null) : null
  useEffect(() => {
    if (lone !== null) document.querySelector<HTMLElement>(`.cmore[data-for="${CSS.escape(lone)}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [lone])
  // Esc slides every open panel shut. The page key handler skips Esc from a text field (the "+ Tag" field closes first) and while a menu or box is open,
  // and the map mounted last answers, so the open clip is not left. Without a panel the key is not taken.
  // Esc also disarms an armed Delete button; with a panel open it closes the panel as before.
  usePageKeys(openIds.length > 0 || armed !== null ? { escape: () => (setArmed(null), openIds.length > 0 ? closePanel() : undefined) } : {})

  return (
    <>
      <div className="tagbar">
        <TagRow tags={ordered} total={clipping.clips.length} active={active} setFilter={setFilter} store={tags} />
        {rows.length > 0 && (
          <button type="button" className={`fold${allOn ? ' on' : ''}`} title={allOn ? 'Close all (Esc)' : "Open all: every clip's playlists and tags"} aria-label={allOn ? 'Close all' : 'Open all'} aria-pressed={allOn} onClick={toggleAll}>
            <RpIcon name="chevDown" size={13} />
          </button>
        )}
      </div>
      <div className="list">
        {clipping.clips.length === 0 && <div className="empty">No clips yet.</div>}
        {clipping.clips.length > 0 && rows.length === 0 && <div className="empty">No clips match.</div>}
      {rows.map((c) => {
        const inPl = playlistNamesOf(c.id, playlists).join(', ')
        return (
          <Fragment key={c.id}>
          <div className={`crow${c.id === selected ? ' sel' : ''}${run?.playing && run.clipId === c.id ? ' playing' : ''}${isOpen(c.id) || closingIds.includes(c.id) ? ' open' : ''}`} data-clip={c.id} title={run?.playing && run.clipId === c.id ? `Playing on ${run.screen.toUpperCase()}` : undefined} onClick={() => select(c)} onDoubleClick={() => void prv?.load(c)}>
            <div className="thumb" />
            {run?.playing && run.clipId === c.id && <i className="prog" style={{ width: `${Math.min(1, Math.max(0, run.playedMs / Math.max(1, run.totalMs))) * 100}%` }} />}
            <div className="mid">
              <div className="nrow">
                <RowName clip={c} editing={editing === c.id} onEdit={() => setEditing(c.id)} onDone={() => setEditing(null)} />
                <SpeedMenu speed={c.speed ?? 1} label={`Speed of ${c.name}`} onPick={(s) => void actions.setClipSpeed(c.id, s).catch((e: unknown) => toast(`Could not save the speed: ${why(e)}`))} />
              </div>
              <div className="c">
                <AngleMenu variant="clip" cameras={cameras} streamId={c.streamId} name={cameraName(c.streamId)} canAdd={nextCamera(cameras, c.streamId) !== null} onPick={(sid) => actions.setClipCamera(c.id, sid)} onAdd={() => addAngle(c)} />
                {c.tags.length > 0 && <span className="tg">{` · ${c.tags.join(', ')}`}</span>}
                {inPl && (
                  <span className="inpl">
                    <RpIcon name="play" /> {inPl}
                  </span>
                )}
              </div>
            </div>
            <span className="mono">{mmss(clipMs(c))}</span>
            <span className="btns" onDoubleClick={(e) => e.stopPropagation()}>
              <button type="button" className={`more${c.audio === false ? '' : ' on'}`} data-a="audio" role="checkbox" aria-checked={c.audio !== false} aria-label="Audio" title={c.audio === false ? 'Audio off when played on its own: click to turn on' : 'Audio on when played on its own: click to turn off'} onClick={(e) => (e.stopPropagation(), actions.setClipAudio(c.id, c.audio === false))}>
                <RpIcon name="vol" />
              </button>
              {run?.playing && run.clipId === c.id ? (
                <button type="button" className="more" data-a="stop" title={`Stop (${run.screen.toUpperCase()})`} aria-label="Stop" onClick={(e) => (e.stopPropagation(), void stopRun?.(run.screen))}>
                  <RpIcon name="stop" />
                </button>
              ) : (
                <button type="button" className="more" data-a="play" title="Play" aria-label="Play" onClick={(e) => (e.stopPropagation(), void play(c))}>
                  <RpIcon name="play" />
                </button>
              )}
              <button type="button" className={`more${isOpen(c.id) ? ' on' : ''}`} data-a="add" title={isOpen(c.id) ? 'Close (Esc)' : 'Add to a playlist, set tags'} aria-label={isOpen(c.id) ? 'Close (Esc)' : 'Add to a playlist, set tags'} aria-expanded={isOpen(c.id)} onClick={(e) => (e.stopPropagation(), togglePanel(c))}>
                <RpIcon name="plus" />
              </button>
              <button type="button" className={`more${armed === c.id ? ' armed' : ''}`} data-a="del" title="Delete" aria-label={armed === c.id ? `Delete ${c.name}` : 'Delete'} onClick={(e) => (e.stopPropagation(), del(c))}>
                <RpIcon name="bin" />
                {armed === c.id && <span>Delete</span>}
              </button>
            </span>
          </div>
          {(isOpen(c.id) || closingIds.includes(c.id)) && <ClipPanel clip={c} groupId={groupId} tags={tags} hooks={hooks} closing={closingIds.includes(c.id)} onGone={() => goneClosing(c.id)} />}
          </Fragment>
        )
      })}
      </div>
      <TimesFooter segments={times.total > 0 ? [{ ms: times.total, fill: Math.min(1, times.played / times.total) }] : []} total={times.total} played={times.played} left={times.left} playing={!!run?.playing} />
      <div className="cfoot">
        {selClip ? (
          <span className="csel" title={`${selClip.name} ${mmss(clipMs(selClip))}`}>
            Selected <b>{selClip.name}</b> <span className="mono">{mmss(clipMs(selClip))}</span>
          </span>
        ) : (
          <span className="csel none">Select a clip to cue it</span>
        )}
        <button type="button" id="cueClip" className={cued ? 'on' : ''} disabled={!selClip} title="Park the output on the selected clip's first frame, ready to roll (Space plays it)" onClick={cueSelected}>
          <RpIcon name="cue" size={14} /> {cued ? 'Cued' : 'Cue'}
        </button>
      </div>
    </>
  )
}

/** Tag chips: All plus one per tag with its count, fitted to two rows (never All or the active chip), "+ More (n)" and "+". */
function TagRow({ tags, total, active, setFilter, store }: { tags: { name: string; count: number }[]; total: number; active: string | null; setFilter: (t: string | null) => void; store: TagStore }) {
  const row = useRef<HTMLDivElement>(null)
  // Fit after every draw, and whenever the panel changes size.
  useLayoutEffect(() => {
    if (row.current) fitChips(row.current)
  })
  useEffect(() => {
    const el = row.current
    const body = el?.closest<HTMLElement>('#sideBody') ?? el?.parentElement // the tab body, not the `.tagbar` around the row
    if (!el || !body || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => fitChips(el))
    ro.observe(body)
    return () => ro.disconnect()
  }, [])
  const menu = (e: React.MouseEvent, tag: string) => openTagMenu(e, tag, store)
  const more = () => modal(({ close }) => <MoreTags store={store} active={active} pick={(t) => (setFilter(t), close())} />)
  const add = () =>
    ask({ title: 'New tag', text: 'It shows up here and on the Last clip card, ready to tap.', input: true, value: '', ok: 'Add' }, (name) => {
      store.create(name).then(
        () => toast(`Tag "${name}" added`),
        (e: unknown) => toast(`Could not add the tag: ${why(e)}`),
      )
    })
  return (
    <div className="pltabs" ref={row}>
      <button type="button" className={`pt${active === null ? ' on' : ''}`} onClick={() => setFilter(null)}>
        <span>All</span>
        <b>{total}</b>
      </button>
      {tags.map((t) => (
        <button key={t.name} type="button" className={`pt${active === t.name ? ' on' : ''}`} data-tag={t.name} onClick={() => setFilter(t.name)} onContextMenu={(e) => menu(e, t.name)}>
          <span>{t.name}</span>
          <b>{t.count}</b>
        </button>
      ))}
      <button type="button" className="pt more" title="All tags" onClick={more} />
      <button type="button" className="pt add" title="New tag" aria-label="New tag" onClick={add}>
        <RpIcon name="plus" />
      </button>
    </div>
  )
}

/** The More tags box: every tag with its count; a click filters by it and closes the box. */
function MoreTags({ store, active, pick }: { store: TagStore; active: string | null; pick: (tag: string) => void }) {
  const list = orderTags(useSyncExternalStore(store.subscribe, store.tags))
  return (
    <>
      <h3>Tags</h3>
      <p>Show only the clips with this tag.</p>
      <div className="mtags">
        {list.map((t) => (
          <button key={t.name} type="button" className={`rp-tag${active === t.name ? ' on' : ''}`} onClick={() => pick(t.name)} onContextMenu={(e) => openTagMenu(e, t.name, store)}>
            {t.name} {t.count}
          </button>
        ))}
      </div>
      <div className="rp-row" style={{ marginTop: 14 }}>
        <button type="button" data-close>
          Close
        </button>
      </div>
    </>
  )
}

/** The panel under a clip row (#51): the Last clip card's two rows for this clip, Playlist first. Every tap applies at once; there is no OK. */
function ClipPanel({ clip, groupId, tags, hooks, closing, onGone }: { clip: Clip; groupId: string; tags: TagStore; hooks: CardRowHooks; closing: boolean; onGone: () => void }) {
  const known = orderTags(useSyncExternalStore(tags.subscribe, tags.tags)).map((t) => t.name)
  return (
    <div
      className={`cmore${closing ? ' closing' : ''}`}
      data-for={clip.id}
      // The shut animation ends on the panel itself (not on something inside it): then it goes.
      onAnimationEnd={(e) => {
        if (closing && e.target === e.currentTarget) onGone()
      }}
    >
      <div className="cmore-in">
        <div className="cmore-pad">
          <CardRows clip={clip} groupId={groupId} tagStore={tags} fixed={known} onSaved={noop} hooks={hooks} playlistFirst />
        </div>
      </div>
    </div>
  )
}
const noop = () => {}
