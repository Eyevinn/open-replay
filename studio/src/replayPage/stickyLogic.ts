// What a camera click also changes (#57): which playlist entry or clip is loaded on the active screen, as a `Sticky`.
import type { Clip, Playlist } from '../model'
import { NO_STICKY, type Sticky } from './anglesLogic'

export interface StickyInput {
  screen: 'pgm' | 'prv'
  /** The camera (index in the sources) a stream id is, or null when it is none of the group's cameras. */
  indexOf: (streamId: string) => number | null
  /** The stream id of a source, or null. */
  streamIdOf: (index: number) => string | null
  /** The open playlist and the entry playing now on the selected screen's player (the run follows the selected screen), or null. */
  playlist: { open: Playlist | null; now: number | null } | null
  clips: readonly Clip[]
  /** The clip on PRV's clip player. */
  prvClip: Clip | null
  /** The clip put on PGM's clip player (cued or playing), while that player is on program. */
  pgmClip: Clip | null
  /** The clip open in edit mode on the replay playhead. */
  editClip: Clip | null
  save: {
    clip: (clipId: string, streamId: string) => void
    item: (playlistId: string, index: number, streamId: string) => void
  }
  /** Cues the clip again on PRV's clip player from another camera. */
  recuePrv: (clip: Clip, streamId: string) => Promise<unknown>
}

/**
 * The thing a camera click on the active screen also changes. A clip on PRV's player comes first on PRV (it is cued again from the new
 * camera). On either screen a playing playlist entry wins over a clip, as in the mockup. On PGM a clip on PGM's own player is saved only
 * (it is on program) and a clip open in edit mode on the replay playhead is cut to. Nothing loaded (a row that is only selected does not
 * count): `NO_STICKY`.
 */
export function stickyFor(i: StickyInput): Sticky {
  const clipSticky = (clip: Clip, where: 'prv' | 'pgm' | 'cursor'): Sticky['clip'] => ({
    name: clip.name,
    camera: i.indexOf(clip.streamId),
    where,
    save: (index) => {
      const sid = i.streamIdOf(index)
      if (sid) i.save.clip(clip.id, sid)
    },
    ...(where === 'prv'
      ? {
          recue: async (index: number) => {
            const sid = i.streamIdOf(index)
            if (sid) await i.recuePrv(clip, sid)
          },
        }
      : {}),
  })
  if (i.screen === 'prv' && i.prvClip) return { entry: null, clip: clipSticky(i.prvClip, 'prv') }
  const open = i.playlist?.open
  const item = open && i.playlist!.now !== null ? open.items[i.playlist!.now] : undefined
  const entryClip = item ? i.clips.find((c) => c.id === item.clipId) : undefined
  if (open && item && entryClip) {
    return {
      clip: null,
      entry: {
        clip: entryClip.name,
        playlist: open.name,
        camera: i.indexOf(item.streamId ?? entryClip.streamId),
        save: (index) => {
          const sid = i.streamIdOf(index)
          if (sid) i.save.item(open.id, i.playlist!.now!, sid)
        },
      },
    }
  }
  // PRV's own flow has no more than its clip and its playlist run (ADR-0013): the clip put on PGM's player and the one open on PGM's playhead are PGM's.
  if (i.screen === 'prv') return NO_STICKY
  if (i.pgmClip) return { entry: null, clip: clipSticky(i.pgmClip, 'pgm') }
  if (i.editClip) return { entry: null, clip: clipSticky(i.editClip, 'cursor') }
  return NO_STICKY
}
