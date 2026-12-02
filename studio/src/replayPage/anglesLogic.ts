import type { ReplaySource } from '../lib/replayApi'

/**
 * What a camera switch also changes (#57): the playlist entry playing on PGM and the clip that is loaded. Both null: nothing is loaded.
 * `camera` is the loaded thing's camera as an index in the sources, or null when it is none of the group's cameras.
 * `save` stores a new camera (the source index); it shows at once and goes to the API.
 */
export interface Sticky {
  /** A playlist entry plays on PGM, on clip player A, which is on program: it is never cued again (ADR-0002), so the camera is saved for the next play. */
  entry: { clip: string; playlist: string; camera: number | null; save: (index: number) => void } | null
  /**
   * A clip is loaded. `where`: `prv` it sits on PRV's clip player (cued again there with the new camera); `pgm` it sits on PGM's clip
   * player, which is on program (saved only, never cued again); `cursor` it is open in edit mode on the replay playhead (the picture cuts to the camera).
   */
  clip: { name: string; camera: number | null; where: 'prv' | 'pgm' | 'cursor'; save: (index: number) => void; recue?: (index: number) => Promise<unknown> } | null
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
 * The camera is also saved when it is already on air.
 */
export async function switchCamera(
  groupId: string,
  source: ReplaySource,
  program: number | null,
  sticky: Sticky,
  api: { cut: (g: string, i: number) => Promise<unknown> },
): Promise<{ toast: string | null; cut: boolean }> {
  const { entry, clip } = sticky
  if (entry) {
    if (entry.camera === source.index) return { toast: null, cut: false }
    entry.save(source.index)
    return { toast: `${entry.clip} in ${entry.playlist}: ${source.label}, from the next play`, cut: false }
  }
  if (clip?.where === 'pgm') {
    if (clip.camera === source.index) return { toast: null, cut: false }
    clip.save(source.index)
    return { toast: `${clip.name}: ${source.label}, from the next cue`, cut: false }
  }
  const cut = source.index !== program
  if (cut) await api.cut(groupId, source.index)
  if (clip?.where === 'cursor' && clip.camera !== source.index) {
    clip.save(source.index)
    return { toast: `${clip.name}: ${source.label}`, cut }
  }
  return { toast: null, cut }
}

/**
 * A camera click with PRV active and a clip on PRV's clip player: the clip is cued again there with the new camera, then its camera
 * is saved. PRV is not on air, so cueing it is allowed. Nothing happens when the clip already has that camera.
 */
export async function switchPrvClip(source: ReplaySource, clip: NonNullable<Sticky['clip']>): Promise<{ toast: string | null }> {
  if (clip.camera === source.index) return { toast: null }
  await clip.recue?.(source.index)
  clip.save(source.index)
  return { toast: `${clip.name}: ${source.label}` }
}
