import { describe, expect, it } from 'vitest'
import { nextPlaylistName } from './playlistTabLogic'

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
