// Tag first (#65): the card for a range that is not saved yet. It looks like the Last clip card (same classes).
import { useMemo, useRef, useState } from 'react'
import { diffMs } from '../lib/replayV3/ns'
import type { Clip } from '../model'
import { actions, useData } from '../state/store'
import type { TagStore } from './chipMenus'
import { AddChip } from './CardRows'
import { findNamed } from './cardRowsModel'
import { cameraText } from './cameraLabelLogic'
import { currentDraft, discardDraft, updateDraft, useDraft, type Draft } from './clipDraft'
import { toast } from './overlays'
import { mmss } from './quickLogic'
import { saveClip } from './useClipping'
import './draftCard.css'

/** The draft as it is now (the one a handler started with may be older after an await). */
const live = (d: Draft): Draft => currentDraft() ?? d
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

export interface DraftCardProps {
  groupId: string
  tagStore: TagStore
  /** The tag chips of the Last clip card, in the same order. */
  fixed: string[]
  /** The camera selected now (its stream id), or null. */
  streamId: () => string | null
  cameraName: (streamId: string) => string | undefined
  /** A clip was saved from the draft: the Last clip card takes it for when the draft is done. */
  onSaved: (clip: Clip) => void
}

/** The card in Tag first: empty until a range is marked, then the range, tags, playlists and Add. */
export function DraftCard({ groupId, tagStore, fixed, streamId, cameraName, onSaved }: DraftCardProps) {
  const draft = useDraft()
  const d = draft && draft.groupId === groupId ? draft : null
  const { playlists: all } = useData()
  const playlists = useMemo(() => all.filter((p) => p.groupId === groupId), [all, groupId])
  const known = tagStore.tags().map((t) => t.name)
  const busy = useRef(false)
  const [, bump] = useState(0)

  const sid = d ? streamId() : null
  const cam = sid ? cameraText(cameraName(sid), sid) : null
  const addedHere = !!d && !!sid && d.added.some((a) => a.streamId === sid)
  const chips = d ? [...fixed, ...d.tags.filter((t) => !fixed.includes(t))] : fixed

  const add = async () => {
    if (!d || busy.current) return
    const cur = streamId()
    if (!cur) return void toast('Could not save the clip: no camera is selected')
    busy.current = true
    bump((n) => n + 1)
    const label = cameraText(cameraName(cur), cur).text
    try {
      const clip = await saveClip({ groupId, streamId: cur, inT: d.inT, outT: d.outT, at: d.at })
      onSaved(clip)
      toast(`Added Clip ${clip.number} · ${label}`)
      const now = live(d)
      updateDraft({ added: [...now.added.filter((a) => a.streamId !== cur), { streamId: cur, label }] })
      try {
        if (d.tags.length) await actions.setClipTags(clip.id, d.tags)
        for (const pid of d.playlistIds) await actions.addItem(pid, clip.id) // speed 1: an entry starts at 100 % (ADR-0004)
      } catch (e) {
        toast(`Could not save the clip: ${why(e)}`)
      }
      void tagStore.refresh().catch(() => {})
    } catch (e) {
      toast(`Could not save the clip: ${why(e)}`)
    } finally {
      busy.current = false
      bump((n) => n + 1)
    }
  }

  const toggleTag = (t: string) => d && updateDraft({ tags: d.tags.includes(t) ? d.tags.filter((x) => x !== t) : [...d.tags, t] })
  const addTag = async (text: string) => {
    if (!d) return
    const name = findNamed(known, text) ?? text
    try {
      if (!known.includes(name)) await tagStore.create(name)
    } catch (e) {
      return toast(`Could not save the clip: ${why(e)}`)
    }
    const now = live(d)
    if (!now.tags.includes(name)) updateDraft({ tags: [...now.tags, name] })
  }
  const togglePlaylist = (id: string) => d && updateDraft({ playlistIds: d.playlistIds.includes(id) ? d.playlistIds.filter((x) => x !== id) : [...d.playlistIds, id] })
  const addPlaylist = (text: string) => {
    if (!d) return
    const existing = playlists.find((p) => p.name.toLowerCase() === text.toLowerCase())
    const id = existing?.id ?? actions.createPlaylist(text, groupId, { autoPlay: true })
    const now = live(d)
    if (!now.playlistIds.includes(id)) updateDraft({ playlistIds: [...now.playlistIds, id] })
  }

  return (
    <div className="lastc draft" id="lastC">
      <div className="lcn">
        <span className="lcl">New clip</span>
        {d ? <b>Not saved yet</b> : <b className="dim">Mark In and Out, or press Clip</b>}
        {d && cam && (
          <span className="lcm">
            <span className="lcc" title={cam.title}>
              {cam.text}
            </span>
            <i />
            <span className="mono">{mmss(diffMs(d.outT, d.inT))}</span>
          </span>
        )}
        {d && d.added.length > 0 && <span className="dadded">✓ {d.added.map((a) => a.label).join(', ')}</span>}
        <span className="dbtns">
          <button type="button" className="lccue" disabled={!d} onClick={discardDraft}>
            {d && d.added.length > 0 ? 'Done' : 'Discard'}
          </button>
          <button type="button" className="lccue" disabled={!d || busy.current} onClick={() => void add()}>
            {addedHere ? 'Add again' : '+ Add'}
          </button>
        </span>
      </div>
      <div className={`pv${d ? '' : ' off'}`}>
        <span className="pvl">Tags</span>
        {chips.map((t) => {
          const on = !!d && d.tags.includes(t)
          return (
            <button key={t} type="button" className={`pchip${on ? ' on' : ''}`} aria-pressed={on} disabled={!d} onClick={() => toggleTag(t)}>
              {t}
            </button>
          )
        })}
        {d && <AddChip label="+ Tag" placeholder="New or existing tag" list="card-tags" options={known.filter((k) => !chips.includes(k))} onAdd={(t) => void addTag(t)} />}
        {!d && (
          <button type="button" className="pchip add" disabled>
            + Tag
          </button>
        )}
      </div>
      <div className={`pv${d ? '' : ' off'}`}>
        <span className="pvl">Playlist</span>
        {playlists.map((p) => {
          const on = !!d && d.playlistIds.includes(p.id)
          return (
            <button key={p.id} type="button" className={`pchip pl${on ? ' on' : ''}`} aria-pressed={on} disabled={!d} onClick={() => togglePlaylist(p.id)}>
              {on ? '✓ ' : ''}
              {p.name}
            </button>
          )
        })}
        {d ? (
          <AddChip label="+ Playlist" placeholder="New playlist name" onAdd={addPlaylist} />
        ) : (
          <button type="button" className="pchip add" disabled>
            + Playlist
          </button>
        )}
      </div>
    </div>
  )
}
