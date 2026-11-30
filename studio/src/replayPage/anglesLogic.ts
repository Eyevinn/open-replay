import type { ReplaySource } from '../lib/replayApi'

export const TILE_MAX = 184
export const TILE_GAP = 10

/** Tile width in px: 184 at most; when the row is too narrow every tile shrinks to the same width. */
export function tileWidth(rowWidth: number, n: number): number {
  if (n <= 0) return TILE_MAX
  return Math.min(TILE_MAX, (rowWidth - TILE_GAP * (n - 1)) / n)
}

export const TILE_FILL_MAX = 360

/**
 * Tile width in px when the tiles fill the panel (both screens showing). Tries 1 to n rows and keeps the widest 16:10
 * tile that fits the row width and the panel height: at most 360, never under today's one-row `tileWidth`. A tie goes
 * to fewer rows.
 */
export function tileFill(rowWidth: number, height: number, n: number): number {
  const floor = tileWidth(rowWidth, n)
  if (n <= 0 || rowWidth <= 0 || height <= 0) return floor
  let best = floor
  for (let rows = 1; rows <= n; rows++) {
    const perRow = Math.ceil(n / rows)
    const byWidth = (rowWidth - TILE_GAP * (perRow - 1)) / perRow
    const byHeight = ((height - TILE_GAP * (rows - 1)) / rows) * 1.6
    best = Math.max(best, Math.min(byWidth, byHeight, TILE_FILL_MAX))
  }
  return best
}

/** What a camera switch also changes: the open clip (#7) and the playlist entry playing (#10). Both null for now. */
export interface Sticky {
  clip: { name: string; camera: number } | null
  entry: { clip: string; playlist: string; camera: number } | null
}

/**
 * The one function every camera switch goes through. Sticks the camera on the running playlist entry, else on the open
 * clip, else only switches the output. #7 and #10 fill the `stick` hooks; until then both are null.
 */
export async function switchCamera(
  groupId: string,
  source: ReplaySource,
  program: number | null,
  sticky: Sticky,
  api: { setPreview: (g: string, i: number) => Promise<unknown>; take: (g: string) => Promise<unknown> },
): Promise<{ toast: string | null }> {
  if (source.index !== program) {
    await api.setPreview(groupId, source.index)
    await api.take(groupId)
  }
  if (sticky.entry && sticky.entry.camera !== source.index) return { toast: `${sticky.entry.clip} in ${sticky.entry.playlist}: ${source.label}` }
  if (!sticky.entry && sticky.clip && sticky.clip.camera !== source.index) return { toast: `${sticky.clip.name}: ${source.label}` }
  return { toast: null }
}

/** A camera click with PRV active: only the preview is set. It is never taken, so the program is not touched. */
export async function previewCamera(groupId: string, source: ReplaySource, preview: number | null, api: { setPreview: (g: string, i: number) => Promise<unknown> }): Promise<void> {
  if (source.index !== preview) await api.setPreview(groupId, source.index)
}
