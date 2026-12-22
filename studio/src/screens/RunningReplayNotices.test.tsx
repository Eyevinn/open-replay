// #276 (ADR-0025): a library notice on the shared socket makes the page read the named list again, and a reconnect makes it read all four.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { loadLibrary, listTags } = vi.hoisted(() => ({ loadLibrary: vi.fn(async () => {}), listTags: vi.fn(async () => []) }))
vi.mock('../state/store', () => ({
  actions: { setCameras: vi.fn(), settled: vi.fn(async () => {}) },
  loadLibrary,
  useData: () => ({ clips: [], marks: [], playlists: [], tally: false, library: { status: 'loading' }, settings: { markTags: [] }, outputs: [] }),
}))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags } }))
vi.mock('../lib/meters/useProgramMeters', () => ({ useProgramMeters: () => null }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
vi.mock('../lib/replayV3/useReplayV3', async () => {
  const { fakeReplayClient, makeView } = await import('../replayPage/testView')
  // Paused: a player that is live would hold the dial's readout at 100 %, and the socket is what is under test.
  const c = fakeReplayClient(makeView({ motion: { live: false, speed: 0 } })).client
  return { useReplayApi: () => ({ version: 2, features: [] }), useReplayClient: () => c, useOptionalReplayClient: () => c, useReplayView: (x: { getView: () => unknown }) => x.getView() }
})

import { FakeWebSocket, installFakeSocket, sharedState } from '../lib/replayShared/fakeSocket'
import { resetOverlays } from '../replayPage/overlays/overlayStore'
import { RunningReplay } from './RunningReplay'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('open-replay.replay.view', 'both')
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } })))
  vi.useFakeTimers()
  installFakeSocket()
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** The running replay with its socket open and its first state received. */
function open() {
  const flow = (side: 'a' | 'b') => ({
    stromUrl: 'http://api.test/strom', flowId: `f-${side}`, state: 'playing', group: side === 'a' ? 'g1' : 'g1-prv', side, onAir: 'a', programUrl: null, strip: null,
    sources: [], cameras: [], clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
  })
  const status = { running: true, ...flow('a'), prv: flow('b') } as never
  render(<RunningReplay groupId="g1" title="G" status={status} fallback={null} onStatus={() => {}} />)
  const connect = async () => {
    const socket = FakeWebSocket.last()
    await act(async () => {
      socket.open()
      socket.receive({ type: 'snapshot', seq: 1, state: sharedState() })
    })
    return socket
  }
  const notice = (socket: FakeWebSocket, lists: string[]) => act(async () => socket.receive({ type: 'library', groupId: 'g1', lists }))
  return { connect, notice }
}

/** Forget the reads made so far: by opening the page and by the first snapshot. */
const forget = () => {
  loadLibrary.mockClear()
  listTags.mockClear()
}

describe('a library notice reads the named list again (#276)', () => {
  it.each(['marks', 'clips', 'playlists'])('%s: the library, not the tags', async (list) => {
    const page = open()
    const socket = await page.connect()
    forget()
    await page.notice(socket, [list])
    expect(loadLibrary).toHaveBeenCalledTimes(1)
    expect(listTags).not.toHaveBeenCalled()
  })

  it('tags: the tag list, not the library', async () => {
    const page = open()
    const socket = await page.connect()
    forget()
    await page.notice(socket, ['tags'])
    expect(listTags).toHaveBeenCalledWith('g1')
    expect(loadLibrary).not.toHaveBeenCalled()
  })

  it('after a reconnect all four are read again', async () => {
    const page = open()
    const first = await page.connect()
    forget()
    act(() => first.drop())
    await act(async () => vi.advanceTimersByTime(1000))
    expect(FakeWebSocket.last()).not.toBe(first)
    expect(loadLibrary).not.toHaveBeenCalled()
    await page.connect()
    expect(loadLibrary).toHaveBeenCalledTimes(1)
    expect(listTags).toHaveBeenCalledWith('g1')
  })
})
