// The texts of the Live / program viewer (from docs/design/openreplaymock.html: `len`, the `frame` function's tag lines).

const p2 = (n: number) => String(n).padStart(2, '0')

/** A length in whole seconds as `00:04`, or `01:02:03` once there are hours (negative counts as 0). */
export function lenOf(seconds: number): string {
  const d = Math.max(0, Math.round(seconds))
  const h = Math.floor(d / 3600)
  const parts = h ? [h, Math.floor(d / 60) % 60, d % 60] : [Math.floor(d / 60) % 60, d % 60]
  return parts.map(p2).join(':')
}

export interface TagInput {
  /** `view.motion.live`: null while unknown. */
  live: boolean | null
  /** `view.motion.speed` as a factor (1 is normal speed), null while unknown. */
  speed: number | null
  /** How far behind live the picture is, ms. */
  behindMs: number | null
  /** A clip or playlist entry is loaded. */
  clip: boolean
  /** A clip is cued and waiting. */
  cued: boolean
}

/** Playing means a non-zero speed; 0 is paused. */
export const isPlaying = (speed: number | null): boolean => speed !== null && speed !== 0

/** The tag on the picture: `LIVE`, or `Replay 50% · −00:12`, `Clip ◀ 100% · −00:03`, `Cued · −…`, `Paused · −…`. Null while unknown. */
export function liveTagText(i: TagInput): string | null {
  if (i.live === true) return 'LIVE'
  if (i.live === null && i.speed === null) return null
  const what = isPlaying(i.speed)
    ? `${i.clip ? 'Clip' : 'Replay'} ${i.speed! < 0 ? '◀ ' : ''}${Math.abs(Math.round(i.speed! * 100))}%`
    : i.cued
      ? 'Cued'
      : 'Paused'
  return i.behindMs === null ? what : `${what} · −${lenOf(i.behindMs / 1000)}`
}

/** `Angle: Camera 2 – 0.50x`: one decimal for a whole factor (`1.0x`, `-1.0x`), two otherwise. An en dash before the speed. */
export function angleText(name: string | null, speed: number): string {
  const pct = Math.round(speed * 100)
  return `Angle: ${name ?? '–'} – ${(pct / 100).toFixed(pct % 100 ? 2 : 1)}x`
}

/** The text of the clip tag, or '' when nothing is loaded. A playlist entry names its place; a clip names its length. */
export function clipTagText(clip: ClipInfo | null, playlist: PlaylistInfo | null): string {
  if (!clip) return ''
  if (playlist) return `Playlist ${playlist.index + 1}/${playlist.total} · ${clip.name}`
  return `Editing · ${clip.name} · ${(clip.lengthMs / 1000).toFixed(1)} s`
}

/** The clip on the picture, from #7 and #8. */
export interface ClipInfo {
  name: string
  lengthMs: number
}
/** The playlist entry on the picture, from #10: `index` counts from 0. */
export interface PlaylistInfo {
  index: number
  total: number
}
