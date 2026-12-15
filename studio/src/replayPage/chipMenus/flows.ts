import type { Playlist } from '../../model'
import { ask, type MenuItem, openContextMenu, toast } from '../overlays'

// The right-click menus of tag chips and playlist chips, and the rename and delete flows behind them (#2, part B).
// Every flow takes the data actions as input, so the tickets that draw the chips (#8, #9, #10) only attach them:
//   <span className="rp-tag" onContextMenu={(e) => openTagMenu(e, 'Make', tagActions)}>
// There is no menu on "All", "+ More", "+", "+ Tag" or "+ Playlist": do not attach it there.

const plural = (n: number) => `${n} clip${n === 1 ? '' : 's'}`

/** What the tag flows need. `rename` and `remove` change every clip that carries the tag and every tag list. */
export interface TagActions {
  /** How many clips carry the tag. */
  clipCount(tag: string): number
  rename(from: string, to: string): void
  remove(tag: string): void
}

/** What the playlist flows need. `updatePlaylist` and `deletePlaylist` are the store's actions of the same name. */
export interface PlaylistActions {
  playlists(): Playlist[]
  /** True when this is the open playlist and it is playing (not paused). */
  isPlaying(playlist: Playlist): boolean
  updatePlaylist(id: string, patch: { name: string }): void
  deletePlaylist(id: string): void
  /** The store's `copyPlaylist`: saves a copy under `name` and resolves with the new id. */
  copyPlaylist(id: string, name: string): Promise<string>
  /** Opens a playlist; false when the page did not (it is playing, or already open). The page says why. */
  open(id: string): boolean
  /** After a delete, with the playlists that are left, so the page can open the first one with nothing playing. */
  afterDelete?(deleted: Playlist, remaining: Playlist[]): void
}

export function renameTag(tag: string, actions: TagActions): void {
  ask({ title: 'Rename the tag', input: true, value: tag, ok: 'Save' }, (name) => {
    if (name === tag) return
    actions.rename(tag, name)
    toast(`Tag renamed to ${name}`)
  })
}

export function deleteTag(tag: string, actions: TagActions): void {
  const n = actions.clipCount(tag)
  ask(
    {
      title: `Delete the tag "${tag}"?`,
      text: n ? `It comes off ${plural(n)}. The clips stay.` : 'No clip has it.',
      ok: 'Delete',
      danger: true,
    },
    () => {
      actions.remove(tag)
      toast(`Tag "${tag}" deleted`)
    },
  )
}

export function renamePlaylist(playlist: Playlist, actions: PlaylistActions): void {
  ask({ title: 'Rename the playlist', input: true, value: playlist.name, ok: 'Save' }, (name) => {
    actions.updatePlaylist(playlist.id, { name })
  })
}

/** Save a copy under a new name and open it. The footer's Save as... and the chip menu's Save a copy... both come here. */
export function saveCopy(playlist: Playlist, actions: PlaylistActions): void {
  ask(
    { title: 'Save the playlist as', text: 'Saves a copy under a new name and opens it. The original stays in the folder.', input: true, value: `${playlist.name} (copy)`, ok: 'Save' },
    (name) => {
      actions.copyPlaylist(playlist.id, name).then(
        (id) => {
          if (actions.open(id)) toast(`Saved "${name}"`)
        },
        (e: unknown) => toast(`Could not save the playlist: ${e instanceof Error ? e.message : String(e)}`),
      )
    },
  )
}

/** Both refusals come before any dialog, from the menu and from the bin in the Playlists box alike. */
export function deletePlaylist(playlist: Playlist, actions: PlaylistActions): void {
  if (actions.playlists().length < 2) return toast("The last playlist can't be deleted")
  if (actions.isPlaying(playlist)) return toast(`"${playlist.name}" is playing. Stop the playlist first.`)
  ask(
    {
      title: `Delete the playlist "${playlist.name}"?`,
      text: `${plural(playlist.items.length)} in it. The clips stay under Clips.`,
      ok: 'Delete',
      danger: true,
    },
    () => {
      actions.deletePlaylist(playlist.id)
      toast(`Playlist "${playlist.name}" deleted`)
      actions.afterDelete?.(
        playlist,
        actions.playlists().filter((p) => p.id !== playlist.id),
      )
    },
  )
}

export function tagMenuItems(tag: string, actions: TagActions): MenuItem[] {
  return [
    { label: `Rename tag "${tag}"`, run: () => renameTag(tag, actions) },
    '-',
    { label: 'Delete tag', danger: true, run: () => deleteTag(tag, actions) },
  ]
}

export function playlistMenuItems(playlist: Playlist, actions: PlaylistActions): MenuItem[] {
  return [
    { label: `Rename "${playlist.name}"`, run: () => renamePlaylist(playlist, actions) },
    { label: 'Save a copy…', run: () => saveCopy(playlist, actions) },
    '-',
    { label: 'Delete playlist', danger: true, run: () => deletePlaylist(playlist, actions) },
  ]
}

type MouseLike = Parameters<typeof openContextMenu>[0]
/** A tag chip's `onContextMenu`. */
export const openTagMenu = (e: MouseLike, tag: string, actions: TagActions) => openContextMenu(e, tagMenuItems(tag, actions))
/** A playlist chip's `onContextMenu`. */
export const openPlaylistMenu = (e: MouseLike, playlist: Playlist, actions: PlaylistActions) =>
  openContextMenu(e, playlistMenuItems(playlist, actions))
