import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { diffMs } from '../lib/replayV3/ns'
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
import { mmss } from './quickLogic'
import { filterClips, liveFilter, loadTab, orderTags, playlistNamesOf, playSpeed, saveTab, sortClips, type SideTab } from './clipsTabLogic'
import type { CardCtl } from './useCardClip'
import type { ViewMode } from './viewerPrefs'
import type { ReplayView } from '../lib/replayV3/types'
import type { ClippingCtl } from './useClipping'
import { AngleMenu } from './AngleMenu'
import { nextCamera, type CameraChoice } from './angleMenuLogic'
import { usePageKeys } from './pageKeys'
import { MarksTab } from './MarksTab'
import type { MarksCtl } from './useMarks'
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

const NO_HOOKS: CardRowHooks = {}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The panel's tab row and body (#9): Clips and Playlist and the Playlist tab (#10). */
const NO_CAMERAS: CameraChoice[] = []

export function SidePanel({ client, clipping, speed, setSpeed, groupId, cameraName, cameras = NO_CAMERAS, card, tagStore, hooks = NO_HOOKS, playlist, onTab, prv, mode = 'both', cue, playOn, cuedView, marks, marksTab = false }: ClipsTabProps & { marks?: MarksCtl; marksTab?: boolean; client: ReplayV3Client; clipping: ClippingCtl; speed: number; setSpeed: (f: number) => void; prv?: PrvLoad; mode?: ViewMode; cue?: (clip: Clip) => Promise<void> | void; playOn?: (clip: Clip) => Promise<boolean> | boolean; cuedView?: ReplayView }) {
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
        <button type="button" id="tClips" className={`t${tab === 'clips' ? ' on' : ''}`} onClick={() => open('clips')}>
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
        {tab === 'clips' && <ClipList client={client} clipping={clipping} prv={prv} playOn={playOn} mode={mode} speed={speed} setSpeed={setSpeed} groupId={groupId} cameraName={cameraName} cameras={cameras} card={card} tags={tags} hooks={wired} filter={filter} setFilter={setFilter} playlists={playlists} />}
        {tab === 'marks' && marks && <MarksTab marks={marks} />}
        {tab === 'playlist' && <PlaylistTab client={client} clipping={clipping} groupId={groupId} cameraName={cameraName} cameras={cameras} card={card} ctl={ctl} cue={cue} cuedView={cuedView} />}
      </div>
    </div>
  )
}

function ClipList({ client, clipping, prv, playOn, mode, speed, setSpeed, groupId, cameraName, cameras = NO_CAMERAS, card, tags, hooks, filter, setFilter, playlists }: Omit<ClipsTabProps, 'tagStore' | 'hooks'> & { client: Pick<ReplayV3Client, 'send'>; clipping: ClippingCtl; prv?: PrvLoad; playOn?: (clip: Clip) => Promise<boolean> | boolean; mode: ViewMode; speed: number; setSpeed: (f: number) => void; playlists: Playlist[]; tags: TagStore; hooks: CardRowHooks; filter: string | null; setFilter: (t: string | null) => void }) {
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

  // One click only selects. A double-click loads the clip in PRV. Play follows the selected screen when both are on view and goes to PGM's
  // clip player, cut to program, otherwise (ADR-0013); on a replay without clip players it plays through the cameras' timeline.
  const select = (c: Clip) => card.pick(c.id)
  const play = async (c: Clip) => {
    select(c)
    // On PGM's clip player, cut to program. The cameras' group is left alone.
    if (playOn && (await playOn(c))) return
    if (mode === 'prv') toast(`Playing ${c.name} on PGM`)
    await clipping.openClip(c)
    if (!speed) setSpeed(1)
    try {
      await client.send({ cmd: 'play', speed: playSpeed(speed) })
    } catch (e) {
      toast(`Could not send: ${why(e)}`)
    }
  }
  const del = (c: Clip) =>
    ask({ title: `Delete "${c.name}"?`, text: 'It also leaves every playlist.', ok: 'Delete', danger: true }, () => {
      if (clipping.open?.id === c.id) clipping.leave()
      if (prv?.open?.id === c.id) prv.leave()
      actions.deleteClip(c.id)
      void tags.refresh().catch(() => {}) // the counts change
    })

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

  // The + panel (#51): one open at a time, and at most one sliding shut. A panel is gone with its row (deleted, or filtered out).
  const [panel, setPanel] = useState<{ open: string | null; closing: string | null }>({ open: null, closing: null })
  const has = (id: string | null) => id !== null && rows.some((r) => r.id === id)
  const openId = has(panel.open) ? panel.open : null
  const closingId = has(panel.closing) && panel.closing !== openId ? panel.closing : null
  const reduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const togglePanel = (c: Clip) =>
    setPanel((p) => {
      const was = has(p.open) ? p.open : null
      if (was === c.id) return { open: null, closing: reduced() ? null : c.id } // the same + again: slides shut
      return { open: c.id, closing: was === null || reduced() ? null : was } // another row's +, or a panel that is still shutting: it opens at once
    })
  const closePanel = () => setPanel((p) => ({ open: null, closing: reduced() || p.open === null ? null : p.open }))
  const goneClosing = (id: string) => setPanel((p) => (p.closing === id ? { ...p, closing: null } : p))
  useEffect(() => {
    if (openId !== null) document.querySelector<HTMLElement>(`.cmore[data-for="${CSS.escape(openId)}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [openId])
  // Esc slides the open panel shut. The page key handler skips Esc from a text field (the "+ Tag" field closes first) and while a menu or box is open,
  // and the map mounted last answers, so the open clip is not left. Without a panel the key is not taken.
  usePageKeys(openId !== null ? { escape: () => closePanel() } : {})

  return (
    <>
      <TagRow tags={ordered} total={clipping.clips.length} active={active} setFilter={setFilter} store={tags} />
      <div className="list">
        {clipping.clips.length === 0 && <div className="empty">No clips yet.</div>}
        {clipping.clips.length > 0 && rows.length === 0 && <div className="empty">No clips match.</div>}
      {rows.map((c) => {
        const inPl = playlistNamesOf(c.id, playlists).join(', ')
        return (
          <Fragment key={c.id}>
          <div className={`crow${c.id === selected ? ' sel' : ''}${c.id === openId || c.id === closingId ? ' open' : ''}`} data-clip={c.id} onClick={() => select(c)} onDoubleClick={() => void prv?.load(c)}>
            <div className="thumb" />
            <div className="mid">
              <RowName clip={c} editing={editing === c.id} onEdit={() => setEditing(c.id)} onDone={() => setEditing(null)} />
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
            <span className="mono">{mmss(diffMs(c.outT, c.inT))}</span>
            <span className="btns" onDoubleClick={(e) => e.stopPropagation()}>
              <button type="button" className="more" data-a="play" title="Play" aria-label="Play" onClick={(e) => (e.stopPropagation(), void play(c))}>
                <RpIcon name="play" />
              </button>
              <button type="button" className={`more${c.id === openId ? ' on' : ''}`} data-a="add" title={c.id === openId ? 'Close (Esc)' : 'Add to a playlist, set tags'} aria-label={c.id === openId ? 'Close (Esc)' : 'Add to a playlist, set tags'} aria-expanded={c.id === openId} onClick={(e) => (e.stopPropagation(), togglePanel(c))}>
                <RpIcon name="plus" />
              </button>
              <button type="button" className="more" data-a="del" title="Delete" aria-label="Delete" onClick={(e) => (e.stopPropagation(), del(c))}>
                <RpIcon name="bin" />
              </button>
            </span>
          </div>
          {(c.id === openId || c.id === closingId) && <ClipPanel clip={c} groupId={groupId} tags={tags} hooks={hooks} closing={c.id === closingId} onGone={() => goneClosing(c.id)} />}
          </Fragment>
        )
      })}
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
    const body = el?.parentElement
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
