import { useEffect, useRef, useState } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { diffMs } from '../lib/replayV3/ns'
import type { Clip, Playlist } from '../model'
import { actions, useData } from '../state/store'
import { RpIcon, ask, toast } from './overlays'
import { mmss } from './quickLogic'
import { loadTab, playlistNamesOf, playSpeed, saveTab, sortClips, subLine, type SideTab } from './clipsTabLogic'
import type { CardCtl } from './useCardClip'
import type { ClippingCtl } from './useClipping'
import './clipsTab.css'

export interface ClipsTabProps {
  groupId: string
  /** The camera's display name for a row's second line. */
  cameraName: (streamId: string) => string
  /** The Last clip card (#8): its clip is the selected row. */
  card: CardCtl
  /** The "+" button of a row (the + box is part B). Without it the button does nothing. */
  onAdd?: (clip: Clip) => void
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The panel's tab row and body (#9): Clips and Playlist (the Playlist tab's content is #10). */
export function SidePanel({ client, clipping, speed, setSpeed, groupId, cameraName, card, onAdd }: ClipsTabProps & { client: Pick<ReplayV3Client, 'send'>; clipping: ClippingCtl; speed: number; setSpeed: (f: number) => void }) {
  const [tab, setTab] = useState<SideTab>(loadTab)
  const open = (t: SideTab) => {
    setTab(t)
    saveTab(t)
  }
  const { playlists } = useData()
  return (
    <div className="side">
      <div className="tabs">
        <button type="button" id="tClips" className={`t${tab === 'clips' ? ' on' : ''}`} onClick={() => open('clips')}>
          <RpIcon name="film" /> Clips
        </button>
        <button type="button" id="tPl" className={`t${tab === 'playlist' ? ' on' : ''}`} onClick={() => open('playlist')}>
          <RpIcon name="grid" /> Playlist
        </button>
      </div>
      <div id="sideBody" className="sidebody">
        {tab === 'clips' && <ClipList client={client} clipping={clipping} speed={speed} setSpeed={setSpeed} groupId={groupId} cameraName={cameraName} card={card} onAdd={onAdd} playlists={playlists} />}
      </div>
    </div>
  )
}

function ClipList({ client, clipping, speed, setSpeed, cameraName, card, onAdd, playlists }: ClipsTabProps & { client: Pick<ReplayV3Client, 'send'>; clipping: ClippingCtl; speed: number; setSpeed: (f: number) => void; playlists: Playlist[] }) {
  const [editing, setEditing] = useState<string | null>(null)
  // While a name field is open the list is not redrawn: it keeps the rows it had when the field opened.
  const frozen = useRef<Clip[] | null>(null)
  const live = sortClips(clipping.clips)
  if (editing === null) frozen.current = null
  else frozen.current ??= live
  const rows = frozen.current ?? live
  const selected = card.clip?.id ?? null

  const load = (c: Clip) => {
    card.pick(c.id)
    return clipping.openClip(c)
  }
  const play = async (c: Clip) => {
    await load(c)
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
      actions.deleteClip(c.id)
    })

  if (rows.length === 0) return <div className="list"><div className="empty">No clips yet.</div></div>
  return (
    <div className="list">
      {rows.map((c) => {
        const inPl = playlistNamesOf(c.id, playlists).join(', ')
        return (
          <div key={c.id} className={`crow${c.id === selected ? ' sel' : ''}`} data-clip={c.id} onClick={() => void load(c)}>
            <div className="thumb" />
            <div className="mid">
              <RowName clip={c} editing={editing === c.id} onEdit={() => setEditing(c.id)} onDone={() => setEditing(null)} />
              <div className="c">
                {subLine(cameraName(c.streamId), c.tags)}
                {inPl && (
                  <span className="inpl">
                    <RpIcon name="play" /> {inPl}
                  </span>
                )}
              </div>
            </div>
            <span className="mono">{mmss(diffMs(c.outT, c.inT))}</span>
            <span className="btns">
              <button type="button" className="more" data-a="play" title="Play" aria-label="Play" onClick={(e) => (e.stopPropagation(), void play(c))}>
                <RpIcon name="play" />
              </button>
              <button type="button" className="more" data-a="add" title="Add to a playlist, set tags" aria-label="Add to a playlist, set tags" onClick={(e) => (e.stopPropagation(), onAdd?.(c))}>
                <RpIcon name="plus" />
              </button>
              <button type="button" className="more" data-a="del" title="Delete" aria-label="Delete" onClick={(e) => (e.stopPropagation(), del(c))}>
                <RpIcon name="bin" />
              </button>
            </span>
          </div>
        )
      })}
    </div>
  )
}

function RowName({ clip, editing, onEdit, onDone }: { clip: Clip; editing: boolean; onEdit: () => void; onDone: () => void }) {
  const done = useRef(false)
  useEffect(() => {
    if (editing) done.current = false
  }, [editing])
  if (!editing) {
    return (
      <div className="n" title="Double-click the name to rename" onDoubleClick={(e) => (e.stopPropagation(), onEdit())}>
        {clip.name}
      </div>
    )
  }
  const finish = (text: string, save: boolean) => {
    if (done.current) return
    done.current = true
    onDone()
    const name = text.trim()
    if (!save || !name || name === clip.name) return
    actions.renameClip(clip.id, name).then(
      () => toast(`Renamed to ${name}`),
      (e: unknown) => toast(`Could not rename the clip: ${why(e)}`),
    )
  }
  return (
    <input
      className="nedit"
      autoFocus
      aria-label="Clip name"
      defaultValue={clip.name}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation() // typing in a field never triggers page shortcuts
        if (e.key === 'Enter') finish(e.currentTarget.value, true)
        else if (e.key === 'Escape') finish('', false)
      }}
      onBlur={(e) => finish(e.currentTarget.value, true)}
    />
  )
}
