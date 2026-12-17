import { useEffect, useMemo, useRef, useState } from 'react'
import type { Clip, Playlist } from '../model'
import { actions, useData } from '../state/store'
import { openPlaylistMenu, openTagMenu, type PlaylistActions, type TagStore } from './chipMenus'
import { toast } from './overlays'
import { findNamed, topTags } from './cardRowsModel'
import { setCardNames } from './cardNames'
import { useKeyHint, useShortcuts } from './useShortcuts'

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Hooks for the tickets that own the menus and the playlist run (#9, #10). All optional; none does anything yet. */
export interface CardRowHooks {
  /** Replaces the tag chip's right-click menu (default: #2's Rename / Delete tag). */
  onTagMenu?: (e: React.MouseEvent, tag: string) => void
  /** Replaces the playlist chip's right-click menu (default: #2's Rename / Delete playlist). */
  onPlaylistMenu?: (e: React.MouseEvent, playlist: Playlist) => void
  /** The clip was taken out of this playlist from the card. A run of the playlist goes on (ADR-0016); this only tells the tab the list changed. */
  onPlaylistLeave?: (playlist: Playlist) => void
  /** The clip was put into this playlist: #10 makes the first entry Next when it is the open one and had no Next. */
  onPlaylistJoin?: (playlist: Playlist) => void
  /** For the default playlist menu: true while this playlist is playing (#10). */
  isPlaying?: (playlist: Playlist) => boolean
  /** For the default playlist menu's Save a copy...: opens the copy (the page's `switchTo`). Without it the copy is saved and stays closed. */
  openPlaylist?: (id: string) => boolean
  /** For the default playlist menu: after a delete (#10 opens the first playlist). */
  afterPlaylistDelete?: PlaylistActions['afterDelete']
}

/** The chip order of the visit: fixed once the tag list has loaded, then new tags join at the end. */
export function useChipOrder(tagStore: TagStore, markTags: string[]) {
  const [, bump] = useState(0)
  const order = useRef<string[] | null>(null)
  const seen = useRef(new Set<string>()) // every name known when the page opened, plus every one added since
  useEffect(() => {
    let live = true
    const loaded = () => {
      if (!live) return
      if (order.current === null) {
        order.current = topTags(tagStore.tags(), markTags)
        tagStore.tags().forEach((t) => seen.current.add(t.name))
      }
      bump((n) => n + 1)
    }
    tagStore.refresh().then(loaded, loaded)
    const off = tagStore.subscribe(() => bump((n) => n + 1))
    return () => {
      live = false
      off()
    }
    // the list is fixed for the visit: later changes to markTags do not reorder it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagStore])
  const names = tagStore.tags().map((t) => t.name)
  if (order.current) {
    for (const n of names)
      if (!seen.current.has(n)) {
        seen.current.add(n) // a tag made during this visit joins at the end
        order.current.push(n)
      }
  }
  return order.current ? order.current.filter((n) => names.includes(n)) : []
}

/** `playlistFirst`: the + box (#9) lists Playlist before Tags; the Last clip card lists Tags first. */
export function CardRows({ clip, groupId, tagStore, fixed, onSaved, hooks, playlistFirst = false, keys = false }: { clip: Clip; groupId: string; tagStore: TagStore; fixed: string[]; onSaved: () => void; hooks: CardRowHooks; playlistFirst?: boolean; keys?: boolean }) {
  const { playlists: all } = useData()
  const playlists = useMemo(() => all.filter((p) => p.groupId === groupId), [all, groupId])
  const chips = [...fixed, ...clip.tags.filter((t) => !fixed.includes(t))]
  const known = tagStore.tags().map((t) => t.name)

  const saved = (p: Promise<void>) =>
    p.then(
      () => {
        onSaved()
        void tagStore.refresh().catch(() => {})
      },
      (e: unknown) => toast(`Could not save the clip: ${why(e)}`),
    )

  const setTag = (tag: string, on: boolean) => saved(actions.setClipTags(clip.id, on ? [...new Set([...clip.tags, tag])] : clip.tags.filter((t) => t !== tag)))

  const addTag = async (text: string) => {
    const name = findNamed(known, text) ?? text
    try {
      if (!known.includes(name)) await tagStore.create(name)
    } catch (e) {
      return toast(`Could not save the clip: ${why(e)}`)
    }
    if (!clip.tags.includes(name)) await setTag(name, true)
    else onSaved()
  }

  const inList = (p: Playlist) => p.items.some((i) => i.clipId === clip.id)
  const togglePlaylist = (p: Playlist) => {
    if (inList(p)) {
      void saved(actions.removeClipFromPlaylist(p.id, clip.id).then(() => hooks.onPlaylistLeave?.(p)))
    } else void saved(actions.addItem(p.id, clip.id).then(() => hooks.onPlaylistJoin?.(p))) // no speed: the entry follows its clip (ADR-0015)
  }
  const addPlaylist = (text: string) => {
    const existing = playlists.find((p) => p.name.toLowerCase() === text.toLowerCase())
    const id = existing?.id ?? actions.createPlaylist(text, groupId, { autoPlay: true })
    const name = existing?.name ?? text
    const put = !existing || !inList(existing) ? actions.addItem(id, clip.id) : Promise.resolve()
    void saved(
      put.then(() => {
        if (existing && !inList(existing)) hooks.onPlaylistJoin?.(existing)
        toast(`${clip.name} → ${name}`)
      }),
    )
  }
  const plActions: PlaylistActions = useMemo(
    () => ({
      playlists: () => playlists,
      isPlaying: (p) => hooks.isPlaying?.(p) ?? false,
      updatePlaylist: actions.updatePlaylist,
      deletePlaylist: actions.deletePlaylist,
      copyPlaylist: actions.copyPlaylist,
      open: (id) => hooks.openPlaylist?.(id) ?? true,
      afterDelete: hooks.afterPlaylistDelete,
    }),
    [playlists, hooks],
  )

  // The keys "Tag the last clip n" and "Add the last clip to playlist n" act on this card's clip, in the order of its chips. Only the Last clip card has them.
  const keyHint = useKeyHint()
  const hint = (name: string, row: 'tag' | 'playlist', i: number) => {
    if (!keys || i >= 9) return undefined
    return keyHint(name, `${row}.${i + 1}`) // no title while the action has no key
  }
  const tagKeys: Record<string, () => void> = {}
  const plKeys: Record<string, () => void> = {}
  if (keys) {
    chips.slice(0, 9).forEach((t, i) => (tagKeys[`tag.${i + 1}`] = () => void setTag(t, !clip.tags.includes(t))))
    playlists.slice(0, 9).forEach((p, i) => (plKeys[`playlist.${i + 1}`] = () => void (inList(p) ? undefined : togglePlaylist(p))))
  }
  useShortcuts({ ...tagKeys, ...plKeys })
  const chipNames = chips.join('\n')
  const listNames = playlists.map((p) => p.name).join('\n')
  useEffect(() => {
    if (keys) setCardNames({ tags: chipNames ? chipNames.split('\n') : [], playlists: listNames ? listNames.split('\n') : [] })
  }, [keys, chipNames, listNames])

  const tagsRow = (
      <div className="pv" key="tags">
        <span className="pvl">Tags</span>
        {chips.map((t, i) => {
          const on = clip.tags.includes(t)
          return (
            <button key={t} type="button" className={`pchip${on ? ' on' : ''}`} aria-pressed={on} title={hint(t, 'tag', i)} onClick={() => void setTag(t, !on)} onContextMenu={(e) => (hooks.onTagMenu ?? ((ev, tag) => openTagMenu(ev, tag, tagStore)))(e, t)}>
              {t}
            </button>
          )
        })}
        <AddChip key={clip.id} label="+ Tag" placeholder="New or existing tag" list="card-tags" options={known.filter((k) => !chips.includes(k))} onAdd={(t) => void addTag(t)} />
      </div>
  )
  const playlistRow = (
      <div className="pv" key="playlist">
        <span className="pvl">Playlist</span>
        {playlists.map((p, i) => {
          const on = inList(p)
          return (
            <button key={p.id} type="button" className={`pchip pl${on ? ' on' : ''}`} aria-pressed={on} title={hint(p.name, 'playlist', i)} onClick={() => togglePlaylist(p)} onContextMenu={(e) => (hooks.onPlaylistMenu ?? ((ev, pl) => openPlaylistMenu(ev, pl, plActions)))(e, p)}>
              {on ? '✓ ' : ''}
              {p.name}
            </button>
          )
        })}
        <AddChip key={clip.id} label="+ Playlist" placeholder="New playlist name" onAdd={addPlaylist} />
      </div>
  )
  return <>{playlistFirst ? [playlistRow, tagsRow] : [tagsRow, playlistRow]}</>
}

export const BLUR_CLOSE_MS = 150

/** A dashed "+ …" chip that turns into a field: Enter with text adds, Enter on nothing and Esc close, clicking away closes after 150 ms. */
export function AddChip({ label, placeholder, list, options, onAdd }: { label: string; placeholder: string; list?: string; options?: string[]; onAdd: (text: string) => void }) {
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  if (!open)
    return (
      <button type="button" className="pchip add" onClick={() => setOpen(true)}>
        {label}
      </button>
    )
  return (
    <>
      <input
        autoFocus
        type="text"
        className="padd"
        aria-label={label}
        placeholder={placeholder}
        list={list}
        onKeyDown={(e) => {
          e.stopPropagation() // typing in a field never triggers page shortcuts
          if (e.key === 'Enter') {
            const text = e.currentTarget.value.trim()
            clearTimeout(timer.current)
            setOpen(false)
            if (text) onAdd(text)
          } else if (e.key === 'Escape') {
            clearTimeout(timer.current)
            setOpen(false)
          }
        }}
        onBlur={() => {
          clearTimeout(timer.current)
          timer.current = setTimeout(() => setOpen(false), BLUR_CLOSE_MS)
        }}
      />
      {list && (
        <datalist id={list}>
          {options?.map((o) => (
            <option key={o} value={o} />
          ))}
        </datalist>
      )}
    </>
  )
}
