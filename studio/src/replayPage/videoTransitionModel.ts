import type { PlaylistVideoTransition, VideoTransition } from '../model'

export type FullVideoTransition = Required<PlaylistVideoTransition>
export type VideoKey = keyof FullVideoTransition
/** The settings an entry can override. */
export type VideoEntryKey = keyof VideoTransition

/** What the system defaults are until someone changes them, and what a playlist with no settings reads as (`src/lib/video-transition.ts`). */
export const VIDEO_DEFAULTS: FullVideoTransition = { type: 'cut', durationMs: 400, alignment: 'centred', curve: 'linear', fadeColour: '#000000', wipeDirection: 'leftToRight', fadeInMs: 0, fadeOutMs: 0 }

export const VIDEO_ENTRY_KEYS: readonly VideoEntryKey[] = ['type', 'durationMs', 'alignment', 'curve', 'fadeColour', 'wipeDirection']

/** The playlist's settings as they apply. */
export const playlistVideo = (playlist: PlaylistVideoTransition | undefined): FullVideoTransition => ({ ...VIDEO_DEFAULTS, ...playlist })

/** How the picture goes into an entry: each setting is the entry's own, else the playlist's. */
export const entryVideo = (playlist: PlaylistVideoTransition | undefined, entry: VideoTransition | undefined): FullVideoTransition => ({ ...playlistVideo(playlist), ...entry })

const FADES: readonly FullVideoTransition['type'][] = ['fadeIn', 'fadeOut', 'vFade']

/** Whether a transition of this type has a use for the setting. */
export function usesSetting(type: FullVideoTransition['type'], key: VideoEntryKey): boolean {
  if (key === 'type') return true
  if (key === 'fadeColour') return FADES.includes(type)
  if (key === 'wipeDirection') return type === 'wipe'
  return type !== 'cut'
}

/** Always shown until Strom's replay player makes the transitions (#332). */
export const VIDEO_NOTE = 'Note: the picture cuts between the clips for now.'

export const VIDEO_CHOICES = {
  type: [['cut', 'Cut'], ['mix', 'Mix'], ['wipe', 'Wipe'], ['fadeIn', 'Fade in'], ['fadeOut', 'Fade out'], ['vFade', 'V fade']],
  alignment: [['centred', 'Centred on the cut'], ['start', 'Starts at the cut'], ['end', 'Ends at the cut']],
  curve: [['linear', 'Linear']],
  wipeDirection: [['leftToRight', 'Left to right'], ['rightToLeft', 'Right to left']],
} as const
