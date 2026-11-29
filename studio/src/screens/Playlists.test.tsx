import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ groups: [] as { id: string; name: string }[], create: vi.fn(() => 'p') }))
vi.mock('../state/store', () => ({
  actions: { createPlaylist: h.create },
  useData: () => ({ playlists: [], clips: [], groups: h.groups, library: { ready: true } }),
}))
vi.mock('../components/PlaylistPlayer', () => ({ PlaylistPlayer: () => null }))
vi.mock('../components/Bits', () => ({ LibraryNotice: () => null }))

import { Playlists } from './Playlists'

const make = (name: string) => {
  fireEvent.change(screen.getByPlaceholderText('Half-time'), { target: { value: name } })
  fireEvent.click(screen.getByText('Create playlist'))
}

describe('Playlists screen', () => {
  beforeEach(() => { cleanup(); h.create.mockClear() })
  it('creates in the chosen group', () => {
    h.groups = [{ id: 'g1', name: 'One' }, { id: 'g2', name: 'Two' }]
    render(<Playlists />)
    fireEvent.change(screen.getByLabelText('Group of the new playlist'), { target: { value: 'g2' } })
    make('Half')
    expect(h.create).toHaveBeenCalledWith('Half', 'g2')
  })
  it('defaults to the first group', () => {
    h.groups = [{ id: 'g1', name: 'One' }, { id: 'g2', name: 'Two' }]
    render(<Playlists />)
    make('Half')
    expect(h.create).toHaveBeenCalledWith('Half', 'g1')
  })
  it('with no group, says so and creates nothing', () => {
    h.groups = []
    render(<Playlists />)
    make('Half')
    expect(h.create).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/Make a group first/)
  })
})
