import type { AudioTransition, PlaylistAudioTransition, VideoTransition } from '../model'

export type FullTransition = Required<PlaylistAudioTransition>
export type TransitionKey = keyof FullTransition

/** What the system defaults are until someone changes them. */
export const BUILT_IN_DEFAULTS: FullTransition = { type: 'mix', durationMs: 200, alignment: 'centred', offsetMs: 0, curve: 'equalPower', fadeInMs: 0, fadeOutMs: 0 }
/** What a playlist with no settings of its own reads as, as the API reads it (`src/lib/audio-transition.ts`): a cut with no fades. */
const UNSET: FullTransition = { ...BUILT_IN_DEFAULTS, type: 'cut' }

/** The playlist's settings as they apply. */
export const playlistTransition = (playlist: PlaylistAudioTransition | undefined): FullTransition => ({ ...UNSET, ...playlist })

/** How the sound goes into an entry: each setting is the entry's own, else the playlist's. */
export const entryTransition = (playlist: PlaylistAudioTransition | undefined, entry: AudioTransition | undefined): FullTransition => ({ ...playlistTransition(playlist), ...entry })

export const hasOwnTransition = (entry: AudioTransition | VideoTransition | undefined) => Object.keys(entry ?? {}).length > 0

/** Shown when Strom does not have transitions. */
export const TRANSITION_NOTE = 'Note: the sound plays without these transitions for now.'

export const CHOICES = {
  type: [['cut', 'Cut'], ['mix', 'Mix'], ['fadeIn', 'Fade in'], ['fadeOut', 'Fade out'], ['vFade', 'V fade']],
  alignment: [['centred', 'Centred on the cut'], ['start', 'Starts at the cut'], ['end', 'Ends at the cut']],
  curve: [['equalPower', 'Equal power'], ['linear', 'Linear']],
} as const

export const NUMBERS = {
  durationMs: { label: 'Duration (ms)', min: 0, max: 2000 },
  offsetMs: { label: 'Offset (ms)', min: -2000, max: 2000 },
  fadeInMs: { label: 'Playlist fade-in (ms)', min: 0, max: 2000 },
  fadeOutMs: { label: 'Playlist fade-out (ms)', min: 0, max: 2000 },
} as const
export type NumberKey = keyof typeof NUMBERS

/** Whole milliseconds within the setting's limits, else why not. */
export function parseMs(key: NumberKey, text: string): { value: number } | { error: string } {
  const { label, min, max } = NUMBERS[key]
  const t = text.trim()
  const value = Number(t)
  if (!/^-?\d+$/.test(t) || value < min || value > max) return { error: `${label.replace(' (ms)', '')}: type whole milliseconds, ${min} to ${max}.` }
  return { value }
}
