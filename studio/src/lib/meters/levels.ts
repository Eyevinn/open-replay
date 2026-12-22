/** A level in dBFS per channel (left, right): what Strom reports for a program or a player. */
export interface Level {
  peak: number[]
  rms: number[]
}

type MeterScreen = 'pgm' | 'prv'

/**
 * The latest level of each screen's program, as the API's meter feed sends it. A screen is missing until its flow has reported.
 * `tracks` is there when the flow carries audio tracks apart (#271): one entry per track, track `k` at index `k`, null without a level.
 */
export type MeterFrame = Partial<Record<MeterScreen, Level>> & { tracks?: Partial<Record<MeterScreen, (Level | null)[]>> }

/** The frame without any level, keeping the number of tracks, so that a quiet feed empties the bars and does not change how many there are. */
export function silentFrame({ tracks }: MeterFrame): MeterFrame {
  if (!tracks) return {}
  const empty = (l?: (Level | null)[]) => l?.map(() => null)
  return { tracks: { ...(tracks.pgm ? { pgm: empty(tracks.pgm) } : {}), ...(tracks.prv ? { prv: empty(tracks.prv) } : {}) } }
}

/** The scale, in dB: the same as Open Live's meters. Silence and anything below the scale is the bottom. */
export const DB_MIN = -60
export const DB_MAX = 0
/** Green up to -18 dB, amber to -6 dB, red above. */
export const AMBER_DB = -18
export const RED_DB = -6

export const dbToRatio = (db: number): number => Math.max(0, Math.min(1, (db - DB_MIN) / (DB_MAX - DB_MIN)))

export type Zone = 'silent' | 'green' | 'amber' | 'red'
export const zoneOf = (db: number | null): Zone => (db === null || !Number.isFinite(db) || db < DB_MIN ? 'silent' : db > RED_DB ? 'red' : db > AMBER_DB ? 'amber' : 'green')

/** How fast the peak-hold line falls, in dB a second. */
export const HOLD_FALL_DB_PER_S = 12
/** The hold line after `dtMs`: it stays at the highest peak and then falls, never below the bar itself. */
export const nextHold = (hold: number, peak: number, dtMs: number): number => Math.max(peak, hold - (HOLD_FALL_DB_PER_S * Math.max(0, dtMs)) / 1000)

/** The loudest channel, or null when there is none. */
export const loudest = (peak: readonly number[] | null | undefined): number | null => (peak && peak.length > 0 ? Math.max(...peak) : null)

/** The numeric readout: one decimal, and a minus sign with infinity below the scale. */
export const readoutOf = (db: number | null): string => (zoneOf(db) === 'silent' ? '−∞' : db!.toFixed(1))

const isDb = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const channels = (v: unknown): number[] | null => (Array.isArray(v) && v.length > 0 && v.every(isDb) ? (v as number[]) : null)

/** One level from JSON (`{peak: [L, R], rms: [L, R]}`), or null when it is not one. */
export function levelOf(v: unknown): Level | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const peak = channels(o['peak'])
  const rms = channels(o['rms'])
  return peak && rms ? { peak, rms } : null
}

/** A meter feed message (`{pgm: {...}, prv: {...}}`), keeping what is a level. Anything else is an empty frame. */
export function parseMeterFrame(text: string): MeterFrame {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return {}
  }
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const pgm = levelOf(o['pgm'])
  const prv = levelOf(o['prv'])
  const t = o['tracks'] && typeof o['tracks'] === 'object' ? (o['tracks'] as Record<string, unknown>) : {}
  const tracks: NonNullable<MeterFrame['tracks']> = {}
  for (const screen of ['pgm', 'prv'] as const) {
    const list = t[screen]
    if (Array.isArray(list) && list.length > 0) tracks[screen] = list.map(levelOf)
  }
  return { ...(pgm ? { pgm } : {}), ...(prv ? { prv } : {}), ...(tracks.pgm || tracks.prv ? { tracks } : {}) }
}

/** The levels of Strom's replay state (`audio_levels`, keyed by player block id), keeping what is a level. Missing means none. */
export function audioLevelsOf(v: unknown): Record<string, Level> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, Level> = {}
  for (const [block, raw] of Object.entries(v as Record<string, unknown>)) {
    const l = levelOf(raw)
    if (l) out[block] = l
  }
  return out
}
