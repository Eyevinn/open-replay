// The Clips tab (#9 part A): the rules that need no React. Times are nanosecond strings on the group's axis.
import type { TagDoc } from '../lib/libraryApi'
import type { Clip, Playlist } from '../model'

export type SideTab = 'clips' | 'playlist'
const TAB_KEY = 'open-replay.replay.sideTab'

/** The open tab; the Playlist tab on a first visit (nothing kept) or when the kept value is not a tab. */
export function loadTab(): SideTab {
  try {
    return localStorage.getItem(TAB_KEY) === 'clips' ? 'clips' : 'playlist'
  } catch {
    return 'playlist'
  }
}
export function saveTab(t: SideTab): void {
  try {
    localStorage.setItem(TAB_KEY, t)
  } catch {
    // private mode or full storage: the tab is just not kept
  }
}

/** Newest first by In time, compared as BigInt (never as a number: the times are too long). A copy; the input is untouched. */
export function sortClips(clips: readonly Clip[]): Clip[] {
  return [...clips].sort((a, b) => {
    const x = BigInt(a.inT)
    const y = BigInt(b.inT)
    return x === y ? 0 : x < y ? 1 : -1
  })
}

/** The names of the playlists that hold the clip, in the order the playlists come. */
export function playlistNamesOf(clipId: string, playlists: readonly Pick<Playlist, 'name' | 'items'>[]): string[] {
  return playlists.filter((p) => p.items.some((i) => i.clipId === clipId)).map((p) => p.name)
}

/** The second line of a row: the camera, then " · " and the tags when there are some. */
export function subLine(camera: string, tags: readonly string[]): string {
  return tags.length ? `${camera} · ${tags.join(', ')}` : camera
}

/** Play's speed: the fader's, or 100 % when the fader is at 0. */
export const playSpeed = (fader: number): number => (fader === 0 ? 1 : fader)


/** The filter row's tags: most used first, then A to Z. A copy; the server's list (A to Z) is untouched. */
export function orderTags(tags: readonly TagDoc[]): TagDoc[] {
  return [...tags].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** The clips that carry `tag`, or all of them when no tag is active. */
export const filterClips = (clips: readonly Clip[], tag: string | null): Clip[] => (tag === null ? [...clips] : clips.filter((c) => c.tags.includes(tag)))

/** The active tag if it is still in the list, else null (All): a deleted or renamed-away tag drops the filter. */
export const liveFilter = (active: string | null, names: readonly string[]): string | null => (active !== null && names.includes(active) ? active : null)
