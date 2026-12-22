import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ fetchStreams: vi.fn(), saveChannelName: vi.fn() }))
vi.mock('./tams', async (original) => ({
  ...(await original<typeof import('./tams')>()),
  fetchStreams: h.fetchStreams,
  saveChannelName: h.saveChannelName,
  fetchConnections: vi.fn(async () => []),
}))
vi.mock('../lib/libraryApi', () => ({ libraryId: () => 'x', libraryApi: { load: vi.fn(async () => ({ marks: [], clips: [], playlists: [] })) } }))
vi.mock('../lib/replaySetsApi', () => ({ replaySetsApi: { list: vi.fn(async () => []) } }))

import { actions, useData } from './store'

const stream = (name?: string) => ({ id: 'cam-1', channels: [{ index: 0, label: '', ...(name ? { name } : {}) }] })

afterEach(() => vi.clearAllMocks())

describe('naming a track (#254)', () => {
  it('shows a saved name in the store at once, and a read that began before the save cannot undo it', async () => {
    let answer!: (s: unknown[]) => void
    h.fetchStreams.mockResolvedValue([stream()])
    h.saveChannelName.mockResolvedValue(undefined)
    const state = renderHook(() => useData())
    await waitFor(() => expect(state.result.current.store.streams).toHaveLength(1))

    const { refreshStreams } = await import('./store')
    h.fetchStreams.mockImplementationOnce(() => new Promise((r) => { answer = r })).mockResolvedValue([stream('Arena')])
    const read = refreshStreams()
    await act(() => actions.nameChannel('cam-1', 0, 'Arena'))
    expect(h.saveChannelName).toHaveBeenCalledWith('cam-1', 0, 'Arena')
    expect(state.result.current.store.streams[0]!.channels![0]!.name).toBe('Arena')
    await act(async () => { answer([stream()]); await read })
    expect(state.result.current.store.streams[0]!.channels![0]!.name).toBe('Arena')
  })
})
