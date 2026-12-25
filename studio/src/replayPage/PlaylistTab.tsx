import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import { useReplayView } from '../lib/replayV3/useReplayV3'
import type { AudioChannel, Clip, EndAction, Playlist, PlaylistItem } from '../model'
import { actions, useData } from '../state/store'
import { openPlaylistMenu, renamePlaylist } from './chipMenus'
import { fitChips } from './fitChips'
import { RpIcon, ask, modal, toast } from './overlays'
import { chipTitle, clipOf, effectiveSpeed, clips as clipsText, entryMs, isOn, nextAfterMove, nextAfterRemove, loadPlaylistCompact, nextPlaylistName, passMark, playedMs, savePlaylistCompact, segmentFills, totalMs } from './playlistTabLogic'
import { isCued, mmss } from './quickLogic'
import { END_OPTIONS } from './outputLogic'
import { DestinationPick } from './DestinationPick'
import { chosenDestination } from './exportDestination'
import { startPlaylistExport } from './playlistExport'
import { TimesFooter } from './TimesFooter'
import { PlaylistTransitions, type TransitionView } from './PlaylistTransitions'
import { hasOwnTransition } from './transitionFieldsModel'
import { RowName } from './RowName'
import type { PrvLoad } from './ClipsTab'
import type { CardCtl } from './useCardClip'
import type { ClippingCtl } from './useClipping'
import { openOf, type PlaylistCtl } from './usePlaylistCtl'
import { AngleMenu } from './AngleMenu'
import { SpeedMenu } from './SpeedMenu'
import { ChannelSelector } from './ChannelSelector'
import { nextCamera, type CameraChoice } from './angleMenuLogic'
import { usePageKeys } from './pageKeys'
import { useKeyTitle, useShortcuts } from './useShortcuts'
import { useArmedDelete } from './useArmedDelete'
import { UndoBar, useUndoOffer } from './useUndo'
import { Thumb } from './Thumb'
import './playlistTab.css'

const NO_CAMERAS: CameraChoice[] = []
/** How long ADDED shows, ms. */
const ADDED_MS = 3000
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

interface Row {
  item: PlaylistItem
  index: number
  clip: Clip
}

/**
 * The body of the Playlist tab (#10 part A): the playlist chips and Auto-play, the entries as rows, Total / Played / Left,
 * and Clear, Export (an MP4 of the playlist) and Cue; part B adds Play playlist and Stop (the backend's runner, from entry 1), the
 * playing row and marker, and Played / Left from the run's `index`.
 */
export function PlaylistTab({ client, clipping, groupId, cameraName, cameras = NO_CAMERAS, card, ctl, cue: cueOn, cuedView, prv, entryScreen = 'pgm' }: { client: ReplayV3Client; clipping: ClippingCtl; groupId: string; cameraName: (streamId: string) => string | undefined; cameras?: CameraChoice[]; card: CardCtl; ctl: PlaylistCtl; cue?: (clip: Clip, o?: { fromPlaylist?: boolean }) => Promise<void> | void; cuedView?: ReplayView; prv?: PrvLoad; /** The screen the playing entry is on: PGM when the run is on air, else PRV. */ entryScreen?: 'pgm' | 'prv' }) {
  const clips = clipping.clips
  const clientView = useReplayView(client)
  // Whether the first entry is cued is read from the screen the clip was cued on, when the page says which.
  const view = cuedView ?? clientView
  const { open, next } = ctl
  const streams = useData().store?.streams ?? [] // `store` is always there; some tests stand in a partial snapshot
  /** The channels of a camera (ADR-0022), from the store's streams; none for a camera that is not read. */
  const channelsOf = (streamId: string): AudioChannel[] => streams.find((s) => s.id === streamId)?.channels ?? []
  const items = open?.items ?? []

  const [compact, setCompact] = useState(loadPlaylistCompact)
  const toggleCompact = () => {
    setCompact(!compact)
    savePlaylistCompact(!compact)
  }

  // While a name field is open the rows are not redrawn: they keep what they were when the field opened.
  const [editing, setEditing] = useState<number | null>(null)
  const frozen = useRef<Row[] | null>(null)
  const live: Row[] = items.flatMap((item, index) => {
    const clip = clipOf(clips, item.clipId)
    return clip ? [{ item, index, clip }] : []
  })
  if (editing === null) frozen.current = null
  else frozen.current ??= live
  const rows = frozen.current ?? live
  // An imported clip has no camera: it plays its own file, whatever camera an entry has saved.
  const streamOf = (r: Row) => (r.clip.imported ? r.clip.streamId : (r.item.streamId ?? r.clip.streamId))

  // Drag and drop: `dropAt` is the slot the row lands in, from 0 (above the first row) to the length (below the last). The playing row is never dragged.
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const slotOf = (e: { clientY: number; currentTarget: EventTarget }, index: number) => {
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect()
    return !(e.clientY > b.top + b.height / 2) ? index : index + 1
  }
  const endDrag = () => {
    setDragFrom(null)
    setDropAt(null)
  }

  const { now, paused, seen } = ctl
  const total = open ? totalMs(open, clips) : 0
  const durations = items.map((i) => (isOn(i) ? entryMs(i, clips) : 0))
  const played = Math.min(total, Math.max(0, playedMs(durations, now, ctl.finished, ctl.elapsedMs)))
  const running = open ? ctl.isPlaying(open) : false
  // Another playlist plays out while this one is open (#213): Cue and Play are refused, the strip offers Show and Stop.
  const otherPlaying = ctl.playing && ctl.playing.id !== open?.id ? ctl.playing : null

  // Remove (ADR-0016): the row goes at once; a bar offers Undo for 5 seconds. A later removal replaces the bar.
  const [removed, setRemoved] = useUndoOffer<{ pl: string; index: number; item: PlaylistItem; name: string; next: number | null }>()
  useEffect(() => setRemoved((r) => (r && r.pl !== open?.id ? null : r)), [open?.id])
  // A clip added while the playlist plays shows ADDED for 3 seconds. An Undo puts a row back and is not an add (`quiet`).
  const quiet = useRef(false)
  const lastLen = useRef<{ pl: string; n: number } | null>(null)
  const [added, setAdded] = useState<{ pl: string; at: number[] } | null>(null)
  useEffect(() => {
    const prev = lastLen.current
    lastLen.current = open ? { pl: open.id, n: items.length } : null
    const q = quiet.current
    quiet.current = false
    if (!open || !prev || prev.pl !== open.id || prev.n === 0 || items.length <= prev.n || q || now === null) return
    const at = Array.from({ length: items.length - prev.n }, (_, i) => prev.n + i)
    setAdded((a) => ({ pl: open.id, at: [...(a?.pl === open.id ? a.at : []), ...at] }))
  }, [items.length, open?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!added) return
    const t = setTimeout(() => setAdded(null), ADDED_MS)
    return () => clearTimeout(t)
  }, [added])
  // The selection is an entry (a click on its row), also when the playlist holds the same clip twice. It belongs to the open playlist.
  const [pick, setPick] = useState<{ pl: string; index: number } | null>(null)
  const selIdx = open && pick?.pl === open.id && pick.index < items.length ? pick.index : null
  // The entries the transition settings act on (#309): the selected row, until others are added or taken out. Kept by entry, so a move is followed.
  const [showTrans, setShowTrans] = useState(false)
  const [transView, setTransView] = useState<TransitionView>('video') // kept while the panel is closed
  // While the panel is open the rows are compact, so that the list still shows several entries (#331).
  const smallRows = compact || showTrans
  const [marked, setMarked] = useState<{ pl: string; keys: string[] } | null>(null)
  const keyOf = (i: number) => items[i]?.entryId ?? `#${i}`
  const several = open && marked?.pl === open.id ? marked.keys : null
  const transSel = several ? items.flatMap((_, i) => (several.includes(keyOf(i)) ? [i] : [])) : selIdx !== null ? [selIdx] : []
  // Adding to the selection does not touch Next, and cues nothing.
  const markRows = (indexes: number[]) => open && setMarked({ pl: open.id, keys: indexes.map(keyOf) })
  const toggleMark = (i: number) => markRows(transSel.includes(i) ? transSel.filter((x) => x !== i) : [...transSel, i])
  const transButton = (i: number) => {
    if (!showTrans) {
      setShowTrans(true)
      if (!transSel.includes(i)) markRows([i])
    } else if (transSel.length === 1 && transSel[0] === i) setShowTrans(false) // Fade again on the only selected entry (#320)
    else toggleMark(i)
  }
  const rowClick = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, i: number) => {
    if (e.ctrlKey || e.metaKey) return void (setShowTrans(true), toggleMark(i))
    if (e.shiftKey) {
      const from = selIdx ?? transSel[0] ?? i
      return void (setShowTrans(true), markRows(Array.from({ length: Math.abs(i - from) + 1 }, (_, n) => Math.min(i, from) + n)))
    }
    select(i)
  }
  const select = (index: number | null) => {
    setMarked(null)
    setPick(open && index !== null ? { pl: open.id, index } : null)
    if (index !== null) ctl.setNext(index) // Next follows the selection
  }
  // The row whose clip was double-clicked into PRV's edit mode; it stays marked while that clip is on PRV.
  const [editedAt, setEditedAt] = useState<{ pl: string; index: number } | null>(null)
  const editedRow = open && editedAt?.pl === open.id ? rows.find((r) => r.index === editedAt.index) : undefined
  const editedClip = editedRow && prv?.open?.id === editedRow.clip.id ? editedRow.clip : undefined
  const editedIdx = editedClip ? editedRow!.index : null
  const startEdit = (r: Row) => {
    if (!prv) return
    select(r.index)
    if (open) setEditedAt({ pl: open.id, index: r.index })
    void prv.load(r.clip)
  }
  const onRow = (e: { target: EventTarget }) => !(e.target as Element).closest('button, input, [role="menu"]')

  const cueEntry = items[selIdx ?? 0]
  const cueClip = cueEntry ? clipOf(clips, cueEntry.clipId) : undefined
  const cued = cueClip ? isCued(view, cueClip) : false
  const cue = () => {
    if (otherPlaying) return void toast(`"${otherPlaying.name}" is playing. Stop it first.`)
    if (!cueEntry || !cueClip) return void toast('The playlist is empty')
    card.pick(cueClip.id)
    // The entry's own camera when it has one, else the clip's (an imported clip: always its own file); Next stays where it is.
    const clip = cueEntry.streamId && !cueClip.imported ? { ...cueClip, streamId: cueEntry.streamId } : cueClip
    void (cueOn ? Promise.resolve(cueOn(clip, { fromPlaylist: true })) : clipping.openClip(clip).then(() => toast(`Cued ${cueClip.name}. Space rolls it.`)))
  }

  const clear = () => {
    if (!items.length) return
    ask({ title: 'Clear the playlist?', text: 'The clips stay under Clips.', ok: 'Clear', danger: true }, () => ctl.clear())
  }
  const exportPlaylist = () => open && startPlaylistExport(open.id, chosenDestination())
  // The keys of the buttons below; they work while this tab is open. Export only where its button is enabled.
  useShortcuts({
    cuePlaylist: cue,
    playPlaylist: () => (running ? undefined : ctl.play(selIdx ?? undefined)),
    stopPlaylist: () => (running || otherPlaying ? void ctl.stop() : undefined), // Stop ends the run wherever it is
    exportPlaylist: () => void (open && items.length > 0 ? exportPlaylist() : undefined),
  })
  const keyTitle = useKeyTitle()
  // `+ Add another angle`: a new clip from the next camera, put in as a new entry right below this one with its speed and Tracks; it is selected and scrolled into view.
  const [reveal, setReveal] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (reveal === null) return
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('.prow') ?? [])].find((e) => e.dataset.index === String(reveal))
    if (!row) return
    row.scrollIntoView?.({ block: 'nearest' })
    setReveal(null)
  }, [reveal, items])
  const addAngle = (r: Row) => {
    const to = nextCamera(cameras, streamOf(r))
    const made = open && to && actions.addClipAngle(r.clip.id, to.streamId)
    if (!open || !to || !made) return
    // While the playlist plays, on either screen, a new entry always goes at the end (ADR-0016); otherwise right below this one.
    const atEnd = running
    void actions.addItemAfter(open.id, r.index, made.clip.id, atEnd)
    const at = atEnd ? items.length : r.index + 1
    if (!atEnd && next !== null && next > r.index) ctl.setNext(next + 1) // Next stays on its entry
    card.pick(made.clip.id)
    select(at)
    setReveal(at)
    made.saved.then(
      (saved) => toast(`Saved ${saved.name} from ${to.label}`),
      (e: unknown) => toast(`Could not add the angle: ${why(e)}`),
    )
  }
  // Duplicate (#300): right below this row, or at the end while the playlist plays (ADR-0016). The copy is selected and scrolled into view, and Next goes with it.
  const duplicate = (r: Row) => {
    const atEnd = running
    const at = atEnd ? items.length : r.index + 1
    ctl.duplicateEntry(r.index, atEnd)
    if (open && !atEnd && editedIdx !== null && editedIdx > r.index) setEditedAt({ pl: open.id, index: editedIdx + 1 })
    select(at)
    setReveal(at)
  }
  // The selection follows its entry through a move or a take-out, like Next.
  const moveAbove = (from: number, target: number) => {
    if (!items[from] || target === from || target === from + 1) return
    const sel = selIdx !== null ? nextAfterMove(selIdx, from, from < target ? target - 1 : target, items.length) : null
    ctl.moveAbove(from, target)
    if (open && sel !== null) setPick({ pl: open.id, index: sel })
    if (open && editedIdx !== null) setEditedAt({ pl: open.id, index: nextAfterMove(editedIdx, from, from < target ? target - 1 : target, items.length)! })
  }
  // The bin takes two clicks: the first arms that row's button (it grows into "Delete"), the second removes (with the Undo bar).
  // It disarms after 3 s, on a click elsewhere and on Esc. The row menu's Remove stays one action.
  const { armed, disarm, press } = useArmedDelete()
  usePageKeys(armed !== null ? { escape: disarm } : {})
  const remove = (r: Row) => {
    if (r.index === now) return // the playing row is locked
    const sel = selIdx === r.index ? null : selIdx !== null ? nextAfterRemove(selIdx, r.index, items.length - 1) : null
    setRemoved({ pl: open!.id, index: r.index, item: r.item, name: r.clip.name, next })
    ctl.removeEntry(r.index)
    if (open) setPick(sel === null ? null : { pl: open.id, index: sel })
    setEditedAt(null)
  }
  const undo = () => {
    if (!removed) return
    quiet.current = true
    ctl.restoreEntry(removed.index, removed.item, removed.next)
    setRemoved(null)
  }

  return (
    <>
      <PlaylistChips ctl={ctl} clips={clips} groupId={groupId} screen={entryScreen} compact={smallRows} compactHeld={showTrans} onCompact={toggleCompact} />
      {otherPlaying && (
        <div className="plnow" role="status" data-screen={entryScreen}>
          <RpIcon name="play" size={9} />
          <span className="pn">Playing: {otherPlaying.name}</span>
          <button type="button" data-a="show" onClick={() => ctl.switchTo(otherPlaying)}>
            Show
          </button>
          <button type="button" data-a="stop" onClick={() => void ctl.stop()}>
            Stop
          </button>
        </div>
      )}
      <div className="thead">
        <span />
        <span className="num">#</span>
        <span />
        <span style={{ gridColumn: '4/6' }}>Clip</span>
        <span className="len">Length</span>
        <span className="trk">Audio</span>
        <span />
        <span />
      </div>
      <div className={`list${showTrans ? ' withpanel' : ''}`} ref={listRef}>
        {items.length === 0 && <div className="empty">The playlist is empty. Add clips from Clips.</div>}
        {rows.map((r) => {
          const playing = r.index === now
          const mark = passMark(r.item, r.index, now, seen)
          const isAdded = added?.pl === open?.id && added?.at.includes(r.index)
          const slot = dragFrom !== null && dragFrom !== r.index ? dropAt : null
          // The frame: the playing entry is on PGM when the run is on air, else on PRV; the entry edited on PRV is on PRV.
          const on: 'pgm' | 'prv' | null = playing ? entryScreen : r.index === editedIdx ? 'prv' : null
          const progress = playing ? Math.min(1, Math.max(0, (ctl.elapsedMs ?? 0) / Math.max(1, entryMs(r.item, clips)))) : 0
          const channels = channelsOf(streamOf(r))
          const tracks = channels.length > 1 && <ChannelSelector channels={channels} what={r.item} onToggle={(ch, all) => open && actions.toggleItemChannel(open.id, r.index, ch, all)} />
          return (
          <div
            key={r.index}
            className={`prow${smallRows ? ' compact' : ''}${isOn(r.item) ? '' : ' skipped'}${playing ? ' now' : r.index === selIdx ? ' sel' : ''}${on ? ` on-${on}` : ''}${paused && playing ? ' paused' : ''}${mark ? ' past' : ''}${isAdded ? ' added' : ''}${r.index === editedIdx ? ' edited' : ''}${showTrans && several && transSel.includes(r.index) ? ' multi' : ''}${slot === r.index ? ' drop' : ''}${slot === items.length && r.index === items.length - 1 ? ' dropend' : ''}`}
            data-index={r.index}
            onClick={(e) => onRow(e) && rowClick(e, r.index)}
            onDoubleClick={(e) => onRow(e) && !(e.ctrlKey || e.metaKey || e.shiftKey) && startEdit(r)} // the name's own double-click renames and stops here
            draggable={editing !== r.index && !playing}
            onDragStart={(e) => {
              if (playing) return e.preventDefault()
              setDragFrom(r.index)
              if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', String(r.index)) // Firefox only starts a drag that carries data
              }
            }}
            onDragOver={(e) => {
              if (dragFrom === null) return
              e.preventDefault()
              if (r.index === dragFrom) return void setDropAt(null)
              const at = slotOf(e, r.index)
              if (dropAt !== at) setDropAt(at)
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (dragFrom !== null) moveAbove(dragFrom, slotOf(e, r.index))
              endDrag()
            }}
            onDragEnd={endDrag}
          >
            <span className="grip" aria-hidden="true" style={playing ? { visibility: 'hidden' } : undefined}>
              <RpIcon name="grip" />
            </span>
            <div className="tw">
              <Thumb clip={r.clip} streamId={streamOf(r)} />
              <span className={`num${playing ? ' playing' : ''}`}>
                {playing && (ctl.runState === 'running' || ctl.runState === 'paused') ? (
                  <button type="button" className="pp" title={paused ? 'Resume the playlist' : 'Pause the playlist'} aria-label={paused ? 'Resume the playlist' : 'Pause the playlist'} onClick={(e) => (e.stopPropagation(), void (paused ? ctl.resume() : ctl.pause()))} onDoubleClick={(e) => e.stopPropagation()}>
                    <RpIcon name={paused ? 'play' : 'pause'} />
                  </button>
                ) : playing ? (
                  <RpIcon name="play" />
                ) : (
                  r.index + 1
                )}
              </span>
              {playing && <i className="prog" style={{ width: `${progress * 100}%` }} />}
            </div>
            <div className="mid">
              <div className="tline">
                <RowName clip={r.clip} editing={editing === r.index} onEdit={() => setEditing(r.index)} onDone={() => setEditing(null)} tip="Double-click to rename" />
                {isAdded && !playing && <span className="tag add">ADDED</span>}
                <span className="c">
                  {r.clip.imported ? (
                    <span className="imptag" title="Imported from a storage connection; not a camera">Imported</span>
                  ) : (
                    <AngleMenu variant="entry" cameras={cameras} streamId={streamOf(r)} name={cameraName(streamOf(r))} canAdd={nextCamera(cameras, streamOf(r)) !== null} onPick={(sid) => open && actions.setItemCamera(open.id, r.index, sid)} onAdd={() => addAngle(r)} />
                  )}
                  {mark ? <span className="skipnote"> · {mark}</span> : !isOn(r.item) && <span className="skipnote"> · skipped</span>}
                </span>
                <SpeedMenu speed={effectiveSpeed(r.item, r.clip)} label={`Speed of ${r.clip.name}`} onPick={(s) => open && actions.setItemSpeed(open.id, r.index, s)} />
                {smallRows && tracks && <span className="ctracks">{tracks}</span>}
                <span className="sp" />
                <span className="mono">{mmss(entryMs(r.item, clips))}</span>
                <TransButton item={r.item} index={r.index} name={r.clip.name} pressed={showTrans && transSel.includes(r.index)} onClick={() => transButton(r.index)} />
                <SkipBox on={isOn(r.item)} onChange={(on) => open && actions.setItemEnabled(open.id, r.index, on)} label={`Play ${r.clip.name}`} />
                <button type="button" className="dup" data-a="dup" title="Duplicate" aria-label={`Duplicate ${r.clip.name}`} onClick={(e) => (e.stopPropagation(), duplicate(r))}>
                  <RpIcon name="copy" />
                </button>
                <button type="button" className={`bin${armed === `${open?.id}:${r.index}` ? ' armed' : ''}`} data-a="del" disabled={playing} title={playing ? 'Playing now' : 'Remove from playlist'} aria-label={armed === `${open?.id}:${r.index}` ? `Remove ${r.clip.name}` : `Remove ${r.clip.name} from the playlist`} onClick={(e) => (e.stopPropagation(), press(`${open?.id}:${r.index}`, () => remove(r)))}>
                  <RpIcon name="bin" />
                  {armed === `${open?.id}:${r.index}` && <span>Delete</span>}
                </button>
              </div>
              {!smallRows && tracks && (
                <div className="pv" data-line="tracks">
                  <span className="pvl">Tracks</span>
                  {tracks}
                </div>
              )}
            </div>
          </div>
          )
        })}
      </div>
      {removed && (
        <UndoBar text={`${removed.name} removed`} onUndo={undo} />
      )}
      {editedClip && (
        <div className="editnote" role="status">
          Editing {editedClip.name}. Changes it everywhere it is used.
        </div>
      )}
      {open && showTrans && <PlaylistTransitions playlist={open} selected={transSel} view={transView} onView={setTransView} onClose={() => setShowTrans(false)} />}
      <TimesFooter segments={segmentFills(durations, played)} total={total} played={played} left={total - played} playing={running && now !== null && !paused} />
      <div className="foot">
        <button type="button" onClick={clear}>
          <RpIcon name="bin" /> Clear
        </button>
        <button type="button" id="exportPl" disabled={!open || items.length === 0} title={keyTitle('Add an MP4 of the playlist to the export list in the Output panel: enabled entries, each at its speed and audio. Takes as long as the playlist plays.', 'exportPlaylist')} onClick={exportPlaylist}>
          <RpIcon name="save" /> Export
        </button>
        <DestinationPick />
        <button type="button" aria-expanded={showTrans} title="Video and audio transitions of the playlist and of the selected entries" onClick={() => setShowTrans(!showTrans)}>
          Transitions
        </button>
        <span className="sp" />
        <button type="button" id="cuePl" className={cued ? 'on' : ''} title={keyTitle("Park the output on the Next clip's first frame, ready to roll", 'cuePlaylist')} onClick={cue}>
          <RpIcon name="cue" size={14} /> {cued ? 'Cued' : 'Cue'}
        </button>
        <button type="button" id="playPl" className="teal" title={keyTitle(running ? 'Stop the playlist' : 'Play the playlist', running ? 'stopPlaylist' : 'playPlaylist')} onClick={running ? () => void ctl.stop() : () => ctl.play(selIdx ?? undefined)}>
          {running ? (
            <>
              <RpIcon name="stop" /> Stop
            </>
          ) : (
            <>
              <RpIcon name="ff" /> Play playlist
            </>
          )}
        </button>
      </div>
      {ctl.failed && (
        <div className="failnote" role="alert">
          {ctl.failed}
        </div>
      )}
    </>
  )
}

/** Opens the transitions of one entry. It is marked V for its own video settings and A for its own audio settings. */
function TransButton({ item, index, name, pressed, onClick }: { item: PlaylistItem; index: number; name: string; pressed: boolean; onClick: () => void }) {
  const video = hasOwnTransition(item.videoTransition)
  const audio = hasOwnTransition(item.audioTransition)
  const own = [video && 'video', audio && 'audio'].filter(Boolean).join(' and ')
  return (
    <button type="button" className={`trn${own ? ' own' : ''}`} aria-pressed={pressed} title={own ? `This entry has its own ${own} transition` : 'Transition into this entry'} aria-label={`Transition into entry ${index + 1}, ${name}${own ? `, has its own ${own} settings` : ''}`} onClick={(e) => (e.stopPropagation(), onClick())} onDoubleClick={(e) => e.stopPropagation()}>
      Fade
      {video && <b className="vmark" aria-hidden="true">V</b>}
      {audio && <b className="amark" aria-hidden="true">A</b>}
    </button>
  )
}

/** The tick box of a row: on = the run plays the entry. An outline box with a teal frame and check when on, a grey frame when off. */
function SkipBox({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button type="button" className={`skipbox${on ? ' on' : ''}`} role="checkbox" aria-checked={on} aria-label={label} title={on ? 'Skip this clip' : 'Play this clip again'} onClick={() => onChange(!on)}>
      {on && (
        <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
          <path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  )
}

/** Playlist chips fitted to two rows, "+ More (n)", "+", the Auto-play switch of the open playlist and the Compact chip. */
function PlaylistChips({ ctl, clips, groupId, screen, compact, compactHeld, onCompact }: { ctl: PlaylistCtl; clips: Clip[]; groupId: string; screen: 'pgm' | 'prv'; compact: boolean; /** The rows are compact because the transitions are open. */ compactHeld: boolean; onCompact: () => void }) {
  const { playlists, open } = ctl
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (row.current) fitChips(row.current)
  })
  useEffect(() => {
    const el = row.current
    const body = el?.closest('.sidebody')
    if (!el || !body || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => fitChips(el))
    ro.observe(body)
    return () => ro.disconnect()
  }, [])

  const rename = (p: Playlist) => renamePlaylist(p, ctl.menus)
  const add = () =>
    ask({ title: 'New playlist', input: true, value: nextPlaylistName(playlists.map((p) => p.name)), ok: 'Create' }, (name) => {
      const id = actions.createPlaylist(name, groupId, { autoPlay: true })
      if (ctl.switchTo(id)) toast(`Created "${name}"`)
    })
  const more = () => modal(({ close }) => <PlaylistsBox ctl={ctl} groupId={groupId} close={close} screen={screen} />)
  const on = open?.autoPlay ?? false
  const toggle = () => open && actions.setAutoPlay(open.id, !on)
  return (
    <div className="plbar">
      <div className="pltabs" ref={row}>
        {playlists.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`pt${p.id === open?.id ? ' on' : ''}`}
            data-pl={p.id}
            title={chipTitle(p, clips)}
            onClick={() => ctl.switchTo(p)}
            onDoubleClick={() => rename(p)}
            onContextMenu={(e) => openPlaylistMenu(e, p, ctl.menus)}
          >
            {ctl.isPlaying(p) && (
              <i className="plmark" data-screen={screen} data-playing="true" title="Playing">
                <RpIcon name="play" size={9} />
              </i>
            )}
            <span>{p.name}</span>
            <b>{p.items.length}</b>
          </button>
        ))}
        <button type="button" className="pt more" title="All playlists" onClick={more} />
        <button type="button" className="pt add" title="New playlist" aria-label="New playlist" onClick={add}>
          <RpIcon name="plus" />
        </button>
      </div>
      <label className="plend">
        <span>At end</span>
        {/* Saved on the playlist; the server passes it to a run in progress at once (ADR-0016), so no replay command goes from here. */}
        <select className="plain" aria-label="At end" disabled={!open} value={open?.endAction ?? 'freeze'} onChange={(e) => open && actions.updatePlaylist(open.id, { endAction: e.target.value as EndAction })}>
          {END_OPTIONS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="plauto" htmlFor="plAuto">
        <span>Auto-play</span>
        <button type="button" id="plAuto" role="switch" aria-checked={on} className={`sw${on ? ' on' : ''}`} title="Play the next clip automatically" onClick={toggle} />
      </label>
      <button type="button" id="compactPlaylist" className={`pt${compact ? ' on' : ''}`} aria-pressed={compact} disabled={compactHeld} title={compactHeld ? 'Compact while the transitions are open' : compact ? 'Expand: show each entry with its full picture' : 'Compact: one line per entry'} onClick={onCompact}>
        <RpIcon name={compact ? 'cards' : 'lines'} />
        <span>{compact ? 'Expand' : 'Compact'}</span>
      </button>
    </div>
  )
}

/** The Playlists box: every playlist of the group with its size; a click opens one, the bin deletes (asking once, in place). */
function PlaylistsBox({ ctl, groupId, close, screen }: { ctl: PlaylistCtl; groupId: string; close: () => void; screen: 'pgm' | 'prv' }) {
  const { playlists, clips: all, openPlaylists } = useData() // live: the box outlives the render that opened it
  const list = playlists.filter((p) => p.groupId === groupId)
  const clips = all.filter((c) => c.groupId === groupId)
  const openId = openOf(list, openPlaylists, groupId)?.id
  const [sure, setSure] = useState<string | null>(null)
  const bin = (p: Playlist) => {
    if (ctl.isPlaying(p)) return void toast(`"${p.name}" is playing. Stop the playlist first.`)
    if (sure !== p.id) return setSure(p.id)
    const remaining = list.filter((x) => x.id !== p.id)
    actions.deletePlaylist(p.id)
    ctl.menus.afterDelete?.(p, remaining)
    setSure(null)
  }
  return (
    <>
      <h3>Playlists</h3>
      <p>Click one to open it under the Playlist tab.</p>
      <div className="mlist">
        {list.map((p) => (
          <div
            key={p.id}
            className={`mrow${p.id === openId ? ' cur' : ''}${sure === p.id ? ' sure' : ''}`}
            data-pl={p.id}
            onClick={() => {
              close()
              if (ctl.switchTo(p) || p.id === openId) toast(`Opened "${p.name}"`)
            }}
            onContextMenu={(e) => openPlaylistMenu(e, p, ctl.menus)}
          >
            {ctl.isPlaying(p) && (
              <i className="plmark" data-screen={screen} data-playing="true" title="Playing">
                <RpIcon name="play" size={9} />
              </i>
            )}
            <span className="mn">{p.name}</span>
            <span className="dim">
              {clipsText(p.items.length)} · {mmss(totalMs(p, clips))}
            </span>
            {list.length > 1 && (
              <button type="button" className="mdel bare" title="Delete this playlist" aria-label="Delete this playlist" onClick={(e) => (e.stopPropagation(), bin(p))}>
                {sure === p.id ? 'Delete?' : <RpIcon name="bin" />}
              </button>
            )}
          </div>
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
