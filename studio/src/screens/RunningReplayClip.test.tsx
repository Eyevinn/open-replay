// #279 (ADR-0025): the clip on a screen is the replay's. A clip cued by one client is the outlined camera and the highlighted clip in another: what
// the replay pushes is what this page shows, with no cue of its own to go by. The wiring is in RunningReplay, so this renders it with the real replay page.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const clips = [1, 2].map((n) => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000005000000000', at: 0, durationMs: 5000, tags: [] }))

vi.mock('../state/store', () => ({
  actions: { setCameras: vi.fn(), settled: vi.fn(async () => {}) },
  loadLibrary: vi.fn(),
  useData: () => ({ clips, marks: [], playlists: [], tally: false, library: { status: 'ready' }, settings: { markTags: [] }, outputs: [] }),
}))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../lib/meters/useProgramMeters', () => ({ useProgramMeters: () => null }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
vi.mock('../lib/replayV3/useReplayV3', async () => {
  const { fakeReplayClient, makeView } = await import('../replayPage/testView')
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
  localStorage.setItem('open-replay.replay.view', 'pgm')
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } })))
  installFakeSocket()
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

const cameras = [0, 1].map((i) => ({ index: i, label: `Cam ${i + 1}`, flowId: `cam-${i + 1}`, key: null }))
const flow = (side: 'a' | 'b') => ({
  stromUrl: 'http://api.test/strom', flowId: `f-${side}`, state: 'playing', group: side === 'a' ? 'g1' : 'g1-prv', side, onAir: 'a', programUrl: null,
  strip: { path: '/strip', width: 960, height: 270, tiles: [0, 1].map((i) => ({ index: i, x: i * 480, y: 0, width: 480, height: 270 })) },
  sources: cameras.map((c) => ({ index: c.index, label: c.label })), cameras, clipPlayers: [{ player: 'a', index: 2 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
})

function open() {
  const status = { running: true, ...flow('a'), prv: flow('b') } as never
  const { container } = render(<RunningReplay groupId="g1" title="G" status={status} fallback={null} onStatus={() => {}} />)
  const socket = FakeWebSocket.last()
  act(() => {
    socket.open()
    socket.receive({ type: 'snapshot', seq: 1, state: sharedState({ active: 'pgm' }) })
  })
  let seq = 1
  const change = (changes: { path: string; value: unknown }[]) => act(() => socket.receive({ type: 'change', seq: ++seq, changes }))
  const outlined = () => [...container.querySelectorAll('#angles .ang.on')].map((e) => e.textContent)
  const framed = () => [...container.querySelectorAll('.crow[class*="on-"]')].map((e) => e.getAttribute('data-clip'))
  return { change, outlined, framed }
}

describe('a clip cued by another client', () => {
  it('is the outlined camera and the highlighted clip', () => {
    const page = open()
    expect(page.framed()).toEqual([])
    page.change([{ path: 'screens.pgm.input', value: 2 }, { path: 'screens.pgm.clip', value: { id: 'clip:2', camera: 1 } }])
    expect(page.framed()).toEqual(['clip:2'])
    expect(page.outlined()).toEqual([expect.stringContaining('Cam 2')])
    // Back to live on the clip player: no clip, the camera stays.
    page.change([{ path: 'screens.pgm.clip', value: { id: null, camera: 1 } }])
    expect(page.framed()).toEqual([])
    expect(page.outlined()).toEqual([expect.stringContaining('Cam 2')])
  })
})
