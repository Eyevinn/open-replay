import type { ReplaySource } from '../lib/replayApi'

/**
 * What a camera switch also changes (#57): the playlist entry playing on PGM and the clip that is loaded. Both null: nothing is loaded.
 * `camera` is the loaded thing's camera as an index in the sources, or null when it is none of the group's cameras.
 * `save` stores a new camera (the source index); it shows at once and goes to the API.
 */
export interface Sticky {
  /** A playlist entry plays on PGM, on clip player A, which is on program: it is never cued again (ADR-0002), so the camera is saved for the next play. */
  entry: { clip: string; playlist: string; camera: number | null; imported?: boolean; save: (index: number) => void } | null
  /**
   * A clip is loaded. `where`: `prv` it sits on PRV's clip player (cued again there with the new camera); `pgm` it sits on PGM's clip
   * player, which is on program (saved only, never cued again); `cursor` it is open in edit mode on the replay playhead (the picture cuts to the camera).
   */
  clip: { name: string; camera: number | null; imported?: boolean; where: 'prv' | 'pgm' | 'cursor'; save: (index: number) => void; recue?: (index: number) => Promise<unknown> } | null
  /**
   * A playlist is cued or playing on the active screen's clip player. A camera click shows that camera live: `release` ends the run and empties
   * the player (stop, or clear when only cued) and goes back to the live edge, then the camera is cut to the program. The entry's range is not reused.
   * An imported clip on PRV's player is released the same way: it has no other angle to show.
   */
  playlistLive?: { release: () => Promise<unknown> } | null
}

export const NO_STICKY: Sticky = { clip: null, entry: null }

/** True when a camera click is more than a switch of the picture on PGM: it saves the camera of what is loaded. */
export const sticks = (s: Sticky): boolean => s.entry !== null || (s.clip !== null && s.clip.where !== 'prv')

/** True when a camera click on PGM cuts the picture: not while a playlist entry or a clip on PGM's own player is on air. */
export const cutsPicture = (s: Sticky): boolean => s.entry === null && s.clip?.where !== 'pgm'

/**
 * The one function every camera click on PGM goes through. With a playlist entry playing on PGM, or a clip on PGM's clip player, the
 * camera is saved and the picture is left alone (a player on program is never cued again, ADR-0002; the owner's decision on #57).
 * Otherwise the camera is cut straight to the flow's program, and a clip open in edit mode gets the camera too.
 * The camera is also saved when it is already on air. An imported clip has no camera and nothing is ever saved for it: on PGM's player the
 * click says so, and in edit mode it is a plain cut.
 */
export async function switchCamera(
  groupId: string,
  source: ReplaySource,
  program: number | null,
  sticky: Sticky,
  api: { cut: (g: string, i: number) => Promise<unknown> },
): Promise<{ toast: string | null; cut: boolean }> {
  const { entry, clip } = sticky
  const noCamera = (name: string) => ({ toast: `${name} is imported: it has no camera`, cut: false })
  if (entry) {
    if (entry.imported) return noCamera(entry.clip)
    if (entry.camera === source.index) return { toast: null, cut: false }
    entry.save(source.index)
    return { toast: `${entry.clip} in ${entry.playlist}: ${source.label}, from the next play`, cut: false }
  }
  if (clip?.where === 'pgm') {
    if (clip.imported) return noCamera(clip.name)
    if (clip.camera === source.index) return { toast: null, cut: false }
    clip.save(source.index)
    return { toast: `${clip.name}: ${source.label}, from the next cue`, cut: false }
  }
  const cut = source.index !== program
  if (cut) await api.cut(groupId, source.index)
  if (clip?.where === 'cursor' && !clip.imported && clip.camera !== source.index) {
    clip.save(source.index)
    return { toast: `${clip.name}: ${source.label}`, cut }
  }
  return { toast: null, cut }
}

/** A camera click while a playlist is cued or playing on the screen: the playlist is released and the camera goes live there. */
export async function switchPrvLive(
  groupId: string,
  source: ReplaySource,
  release: () => Promise<unknown>,
  api: { cut: (g: string, i: number) => Promise<unknown> },
): Promise<{ toast: string | null; cut: boolean }> {
  await release()
  await api.cut(groupId, source.index)
  return { toast: null, cut: true }
}

let busy: Promise<void> | null = null
let waiting: (() => Promise<unknown>) | null = null

/** One request at a time, and the last click wins: clicks made while one is in flight are replaced by the newest, which runs after it. */
function latestWins(job: () => Promise<unknown>): Promise<void> {
  if (busy) {
    waiting = job
    return busy
  }
  busy = (async () => {
    try {
      await job()
      while (waiting) {
        const next = waiting
        waiting = null
        await next()
      }
    } finally {
      busy = null
    }
  })()
  return busy
}

/**
 * A camera click with PRV active and a clip on PRV's clip player: the player is pointed at that camera where it stands, so the
 * clip keeps playing from the same moment. The clip's own camera is not changed: saving another angle is a separate action.
 * Rapid clicks do not queue up: the last one wins.
 */
export async function switchPrvClip(source: ReplaySource, clip: NonNullable<Sticky['clip']>): Promise<{ toast: string | null }> {
  await latestWins(async () => void (await clip.recue?.(source.index)))
  return { toast: null }
}
