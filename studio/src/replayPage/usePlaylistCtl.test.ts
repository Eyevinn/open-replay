// The Next pointer across a whole-page sign-in (#188): saved before it, started from afterwards. The store and the run are stubs; nothing is sent.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  playlists: [] as { id: string; groupId: string; name: string; items: { clipId: string; entryId: string }[] }[],
}))
vi.mock('../state/store', () => ({
  useData: () => ({ playlists: h.playlists, openPlaylists: {}, library: { status: 'ok' } }),
  actions: { createPlaylist: vi.fn() },
}))
vi.mock('./usePlaylistRun', () => ({
  usePlaylistRun: () => ({ run: null, active: false, play: vi.fn(), stop: vi.fn(), pause: vi.fn(), resume: vi.fn(), failure: null, dismissFailure: vi.fn() }),
}))
vi.mock('./overlays', () => ({ toast: vi.fn() }))

import { resetSignInState, saveSignInState } from '../lib/signinState'
import { usePlaylistCtl } from './usePlaylistCtl'

const list = (n: number) => ({ id: 'p1', groupId: 'g1', name: 'Playlist 1', items: Array.from({ length: n }, (_, i) => ({ clipId: `c${i}`, entryId: `e${i}` })) })

beforeEach(() => {
  sessionStorage.clear()
  resetSignInState()
})
afterEach(() => resetSignInState())

describe('Next across a sign-in', () => {
  it('saves the Next position of the open playlist and starts from it afterwards', () => {
    h.playlists = [list(4)] as typeof h.playlists
    const first = renderHook(() => usePlaylistCtl('g1', { ensureOne: false, run: false }))
    expect(first.result.current.next).toBe(0)
    act(() => first.result.current.setNext(2))
    expect(first.result.current.next).toBe(2)
    saveSignInState()
    first.unmount()
    resetSignInState() // the page reloads

    const second = renderHook(() => usePlaylistCtl('g1', { ensureOne: false, run: false }))
    expect(second.result.current.next).toBe(2)
    // used once: a later controller starts at the first entry again
    second.unmount()
    const third = renderHook(() => usePlaylistCtl('g1', { ensureOne: false, run: false }))
    expect(third.result.current.next).toBe(0)
  })

  it('does not restore a position past the end of the playlist, and runs nothing', () => {
    sessionStorage.setItem('open-replay-signin-state', JSON.stringify({ route: '#/replay/g1', nexts: { p1: 9 } }))
    h.playlists = [list(2)] as typeof h.playlists
    const { result } = renderHook(() => usePlaylistCtl('g1', { ensureOne: false, run: false }))
    expect(result.current.next).toBe(0)
  })
})
