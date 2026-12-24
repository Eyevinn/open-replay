// What a camera click also changes (#57): which playlist entry or clip is loaded on the active screen, as a `Sticky`.
import type { Clip, Playlist } from '../model'
import { NO_STICKY, type Sticky } from './anglesLogic'

export interface StickyInput {
  screen: 'pgm' | 'prv'
  /** The camera (index in the sources) a stream id is, or null when it is none of the group's cameras. */
  indexOf: (streamId: string) => number | null
  /** The stream id of a source, or null. */
  streamIdOf: (index: number) => string | null
  /** The playlist the run is on (not necessarily the one open in the tab) and the entry playing now on the selected screen's player (the run follows the selected screen), or null. */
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
  /** The clip on PRV was cued from a playlist (the playlist's Cue button), not picked as a plain clip. */
  prvFromPlaylist?: boolean
  /** A playlist run is active on PRV's clip player (the run follows the selected screen). */
  prvRunning?: boolean
  /** Ends the playlist run on PRV, or clears the cued clip when there is no run, so the player is empty. */
  releasePrv?: () => Promise<unknown>
  /** The clip on PGM's player was cued from the playlist's Cue button. */
  pgmFromPlaylist?: boolean
  /** Ends the playlist run on PGM, or clears the cued clip, and goes back to live. */
  releasePgm?: () => Promise<unknown>
}

/**
 * The thing a camera click on the active screen also changes. A clip on PRV's player comes first on PRV (it is cued again from the new
 * camera). On either screen a playing playlist entry wins over a clip, as in the mockup. On PGM a clip on PGM's own player is saved only
 * (it is on program) and a clip open in edit mode on the replay playhead is cut to. An imported clip never gets a camera: on PRV the click
 * releases it and goes live. Nothing loaded (a row that is only selected does not
 * count): `NO_STICKY`.
 */
export function stickyFor(i: StickyInput): Sticky {
  const clipSticky = (clip: Clip, where: 'prv' | 'pgm' | 'cursor'): Sticky['clip'] => ({
    name: clip.name,
    camera: i.indexOf(clip.streamId),
    ...(clip.imported ? { imported: true } : {}),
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
  // A playlist cued or playing on PRV: a camera click shows that camera live and lets the playlist go (not the entry's range, which would freeze at its out point).
  if (i.screen === 'prv' && i.releasePrv && (i.prvRunning || (i.prvClip && i.prvFromPlaylist))) {
    return { entry: null, clip: null, playlistLive: { release: i.releasePrv } }
  }
  // The same on PGM: a playlist playing there (an entry on air) or a clip cued from the playlist. A camera click shows that camera live.
  if (i.screen === 'pgm' && i.releasePgm && ((i.playlist && i.playlist.now !== null) || (i.pgmClip && i.pgmFromPlaylist))) {
    return { entry: null, clip: null, playlistLive: { release: i.releasePgm } }
  }
  if (i.screen === 'prv' && i.prvClip) {
    // An imported clip cannot be cued from a camera: the click leaves it and shows the camera live, as with a playlist (ADR-0021).
    if (i.prvClip.imported) return i.releasePrv ? { entry: null, clip: null, playlistLive: { release: i.releasePrv } } : NO_STICKY
    return { entry: null, clip: clipSticky(i.prvClip, 'prv') }
  }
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
        ...(entryClip.imported ? { imported: true } : {}),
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
