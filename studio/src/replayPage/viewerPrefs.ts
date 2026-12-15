// The sound switch and the headphone slider are remembered in this browser (localStorage), not on the API.

const SOUND_KEY = 'open-replay.replay.sound'
const VOLUME_KEY = 'open-replay.replay.volumeDb'
const VIEW_KEY = 'open-replay.replay.view'

export const DEFAULT_VOLUME_DB = -6
export const MIN_VOLUME_DB = -40
export const MAX_VOLUME_DB = 0

export interface SoundPrefs {
  on: boolean
  volumeDb: number
}

export const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
export const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v)
  } catch {
    // private mode or full storage: the setting just is not kept
  }
}

/** The saved sound switch (default on) and volume (default -6 dB, kept within -40 to 0). */
export function loadSoundPrefs(): SoundPrefs {
  const db = Number(read(VOLUME_KEY))
  const saved = read(VOLUME_KEY) !== null && Number.isFinite(db)
  return {
    on: read(SOUND_KEY) !== 'off',
    volumeDb: saved ? Math.min(MAX_VOLUME_DB, Math.max(MIN_VOLUME_DB, Math.round(db))) : DEFAULT_VOLUME_DB,
  }
}
export const saveSound = (on: boolean) => write(SOUND_KEY, on ? 'on' : 'off')
export const saveVolumeDb = (db: number) => write(VOLUME_KEY, String(db))

/** dB to the linear 0 to 1 the video element wants; the bottom of the slider is silence. */
export const dbToVolume = (db: number): number => (db <= MIN_VOLUME_DB ? 0 : Math.min(1, 10 ** (db / 20)))

/** Which screens the viewer shows: both, the preview only or the program only. */
export type ViewMode = 'both' | 'prv' | 'pgm'
export const VIEW_MODES: readonly ViewMode[] = ['both', 'prv', 'pgm']

/** The saved choice; PRV only when nothing valid is saved (a first visit). */
export function loadViewMode(): ViewMode {
  const v = read(VIEW_KEY)
  return VIEW_MODES.find((m) => m === v) ?? 'prv'
}
export const saveViewMode = (m: ViewMode) => write(VIEW_KEY, m)
