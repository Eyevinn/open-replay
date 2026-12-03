import type { ReplaySource, Strip } from '../lib/replayApi'

/** A strip for tests: the sources side by side in one row of 480x270 tiles. */
export const stripFor = (sources: Pick<ReplaySource, 'index'>[]): Strip => ({
  url: 'strip',
  width: 480 * Math.max(1, sources.length),
  height: 270,
  tiles: sources.map((s, i) => ({ index: s.index, x: i * 480, y: 0, width: 480, height: 270 })),
})
