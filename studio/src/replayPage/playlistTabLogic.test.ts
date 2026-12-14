import { describe, expect, it } from 'vitest'
import { nextPlaylistName, segmentFills } from './playlistTabLogic'

describe('nextPlaylistName', () => {
  it('is "Playlist 1" when the replay has none', () => expect(nextPlaylistName([])).toBe('Playlist 1'))
  it('ignores names that are not of the form "Playlist <n>"', () => expect(nextPlaylistName(['Highlights', 'New playlist'])).toBe('Playlist 1'))
  it('numbers on', () => expect(nextPlaylistName(['Playlist 1'])).toBe('Playlist 2'))
  it('takes the lowest free number, skipping taken ones', () => {
    expect(nextPlaylistName(['Playlist 1', 'Playlist 3'])).toBe('Playlist 2')
    expect(nextPlaylistName(['Playlist 2', 'Playlist 1', 'Playlist 3'])).toBe('Playlist 4')
  })
  it('counts a name as taken only on an exact match', () => expect(nextPlaylistName(['playlist 1', 'Playlist 1 '])).toBe('Playlist 1'))
})

describe('segmentFills (#131)', () => {
  it('nothing played: every segment 0', () => {
    expect(segmentFills([5000, 10000], 0)).toEqual([{ ms: 5000, fill: 0 }, { ms: 10000, fill: 0 }])
  })
  it('mid-clip: entries before are 1, the playing one a fraction, the rest 0', () => {
    expect(segmentFills([36000, 5000, 61000], 38000)).toEqual([{ ms: 36000, fill: 1 }, { ms: 5000, fill: 0.4 }, { ms: 61000, fill: 0 }])
  })
  it('finished: all 1', () => {
    expect(segmentFills([5000, 10000], 15000)).toEqual([{ ms: 5000, fill: 1 }, { ms: 10000, fill: 1 }])
  })
  it('a skipped (0) entry in the middle has no segment and shifts nothing', () => {
    expect(segmentFills([4000, 0, 4000], 6000)).toEqual([{ ms: 4000, fill: 1 }, { ms: 4000, fill: 0.5 }])
  })
  it('nothing to play: no segments', () => {
    expect(segmentFills([], 0)).toEqual([])
    expect(segmentFills([0, 0], 0)).toEqual([])
  })
})
