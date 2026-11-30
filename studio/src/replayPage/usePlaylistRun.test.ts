import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as replayApi from '../lib/replayApi'
import { usePlaylistRun } from './usePlaylistRun'

const stopped = { running: false }
const running = (id: string) => ({ running: true, state: 'running' as const, playlistId: id, index: 0, total: 2 })

let status: Record<'a' | 'b', replayApi.PlaylistRun>
let play: ReturnType<typeof vi.spyOn>
let take: ReturnType<typeof vi.spyOn>
let stop: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  status = { a: stopped, b: stopped }
  vi.spyOn(replayApi, 'playlistRun').mockImplementation(async (_g, p = 'a') => status[p])
  play = vi.spyOn(replayApi, 'playPlaylist').mockImplementation(async (_g, id, p = 'a') => (status[p] = running(id)))
  take = vi.spyOn(replayApi, 'take').mockResolvedValue({ program: 3, preview: 4 })
  stop = vi.spyOn(replayApi, 'stopPlaylist').mockImplementation(async (_g, p = 'a') => (status[p] = stopped))
})
afterEach(() => vi.restoreAllMocks())

describe('a playlist run on PGM (clip player A)', () => {
  it('starts on A and is cut to program by the backend, so it plays on air and PRV is not touched', async () => {
    const { result } = renderHook(() => usePlaylistRun('g1', true, 'a'))
    await act(async () => void (await result.current.play('p1', 1)))
    expect(play).toHaveBeenCalledWith('g1', 'p1', 'a', expect.objectContaining({ preview: false, program: true, secondsAfter: 1 }))
    expect(take).not.toHaveBeenCalled()
    expect(result.current.active).toBe(true)
  })
})

describe('a playlist run on PRV (clip player B)', () => {
  it('starts on B in preview and is not taken: it plays in PRV, and Take puts it on air', async () => {
    const { result } = renderHook(() => usePlaylistRun('g1', true, 'b'))
    await act(async () => void (await result.current.play('p1', 1)))
    expect(play).toHaveBeenCalledWith('g1', 'p1', 'b', expect.objectContaining({ preview: true }))
    expect(take).not.toHaveBeenCalled()
    expect(result.current.run?.playlistId).toBe('p1')
  })

  it('stops the run on B, not the one on A', async () => {
    status.a = running('pa')
    status.b = running('pb')
    const { result } = renderHook(() => usePlaylistRun('g1', true, 'b'))
    await waitFor(() => expect(result.current.active).toBe(true))
    await act(async () => void (await result.current.stop()))
    expect(stop).toHaveBeenCalledWith('g1', 'b')
    expect(status.a.running).toBe(true)
  })
})

describe('two runs at once', () => {
  it('keeps each screen\'s own run: what shows follows the selected player, and switching back reads the other run again', async () => {
    status.a = running('pa') // a playlist is on air on A
    const { result, rerender } = renderHook(({ p }: { p: 'a' | 'b' }) => usePlaylistRun('g1', true, p), { initialProps: { p: 'a' as 'a' | 'b' } })
    await waitFor(() => expect(result.current.run?.playlistId).toBe('pa'))
    rerender({ p: 'b' }) // PRV selected: nothing runs on B
    await waitFor(() => expect(result.current.run?.running).toBe(false))
    status.b = running('pb')
    await act(async () => void (await result.current.play('pb', 1)))
    expect(result.current.run?.playlistId).toBe('pb')
    rerender({ p: 'a' }) // PGM selected again: A's run is still there
    await waitFor(() => expect(result.current.run?.playlistId).toBe('pa'))
  })
})
