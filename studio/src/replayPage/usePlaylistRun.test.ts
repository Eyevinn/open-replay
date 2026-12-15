import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as replayApi from '../lib/replayApi'
import { usePlaylistRun } from './usePlaylistRun'

const stopped = { running: false }
const running = (id: string) => ({ running: true, state: 'running' as const, playlistId: id, index: 0, total: 2 })

let status: Record<'a', replayApi.PlaylistRun>
let play: ReturnType<typeof vi.spyOn>
let stop: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  status = { a: stopped }
  vi.spyOn(replayApi, 'playlistRun').mockImplementation(async (_g, p = 'a') => status[p])
  play = vi.spyOn(replayApi, 'playPlaylist').mockImplementation(async (_g, id, p = 'a') => (status[p] = running(id)))
  stop = vi.spyOn(replayApi, 'stopPlaylist').mockImplementation(async (_g, p = 'a') => (status[p] = stopped))
})
afterEach(() => vi.restoreAllMocks())

describe('a playlist run on PGM (the clip player)', () => {
  it('starts on A and is cut to the flow\'s program by the backend, so it plays on air', async () => {
    const { result } = renderHook(() => usePlaylistRun('g1', true, 'a'))
    await act(async () => void (await result.current.play('p1', 1)))
    expect(play).toHaveBeenCalledWith('g1', 'p1', 'a', expect.objectContaining({ program: true, secondsAfter: 1 }))
    expect(play.mock.calls[0]![3]).not.toHaveProperty('preview')
    expect(result.current.active).toBe(true)
  })
})

describe('a playlist run on PRV\'s own flow (ADR-0013)', () => {
  it('is addressed by PRV\'s group id and cut to PRV\'s program, so PGM is not touched', async () => {
    const { result } = renderHook(() => usePlaylistRun('g1-prv', true, 'a', true))
    await act(async () => void (await result.current.play('p1', 1)))
    expect(play).toHaveBeenCalledWith('g1-prv', 'p1', 'a', expect.objectContaining({ program: true }))
    expect(result.current.run?.playlistId).toBe('p1')
  })

  it('stops the run of the flow', async () => {
    status.a = running('pa')
    const { result } = renderHook(() => usePlaylistRun('g1-prv', true, 'a'))
    await waitFor(() => expect(result.current.active).toBe(true))
    await act(async () => void (await result.current.stop()))
    expect(stop).toHaveBeenCalledWith('g1-prv', 'a')
  })
})

describe('pause and resume (#154)', () => {
  it('post to the player the run is on and take the answer as the status', async () => {
    status.a = running('p1')
    const pause = vi.spyOn(replayApi, 'pausePlaylist').mockImplementation(async () => (status.a = { ...running('p1'), state: 'paused' }))
    const resume = vi.spyOn(replayApi, 'resumePlaylist').mockImplementation(async () => (status.a = running('p1')))
    const { result } = renderHook(() => usePlaylistRun('g1-prv', true, 'a'))
    await waitFor(() => expect(result.current.active).toBe(true))
    await act(async () => void (await result.current.pause()))
    expect(pause).toHaveBeenCalledWith('g1-prv', 'a')
    expect(result.current.run?.state).toBe('paused')
    await act(async () => void (await result.current.resume()))
    expect(resume).toHaveBeenCalledWith('g1-prv', 'a')
    expect(result.current.run?.state).toBe('running')
  })

  it('a refusal re-reads the run and does not toast', async () => {
    status.a = running('p1')
    vi.spyOn(replayApi, 'pausePlaylist').mockImplementation(async () => {
      status.a = stopped
      throw new Error('409')
    })
    const { result } = renderHook(() => usePlaylistRun('g1', true, 'a'))
    await waitFor(() => expect(result.current.active).toBe(true))
    await act(async () => void (await result.current.pause()))
    await waitFor(() => expect(result.current.active).toBe(false))
  })
})
