// #340: the DSK buttons of a running replay. The real replay page inside RunningReplay, on a fake shared socket, so what the shared state says
// reaches the buttons and what a button sends can be read.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { data } = vi.hoisted(() => ({
  data: { clips: [], playlists: [], marks: [], tally: false, library: { status: 'ok' }, settings: { markTags: [] }, outputs: [], openPlaylists: {} },
}))

vi.mock('../state/store', () => ({
  actions: { setCameras: vi.fn(), settled: vi.fn(async () => {}), openPlaylist: vi.fn(), createPlaylist: vi.fn() },
  loadLibrary: vi.fn(),
  useData: () => data,
}))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../lib/meters/useProgramMeters', () => ({ useProgramMeters: () => null }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
vi.mock('../lib/replayV3/useReplayV3', async () => {
  const { fakeReplayClient, makeView } = await import('../replayPage/testView')
  const idle = makeView({ motion: { live: false, speed: 0 } })
  const clients = new Map<string, unknown>()
  const of = (o: { group: string } | null) => {
    if (!o) return null
    if (!clients.has(o.group)) {
      const f = fakeReplayClient(idle)
      clients.set(o.group, { ...f.client, send: f.send, getView: () => idle })
    }
    return clients.get(o.group)
  }
  return { useReplayApi: () => ({ version: 2, features: [] }), useReplayClient: of, useOptionalReplayClient: of, useReplayView: (x: { getView: () => unknown }) => x.getView() }
})

import * as replayApi from '../lib/replayApi'
import { FakeWebSocket, installFakeSocket, sharedState } from '../lib/replayShared/fakeSocket'
import { resetOverlays } from '../replayPage/overlays/overlayStore'
import { RunningReplay } from './RunningReplay'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

const flow = (side: 'a' | 'b') => ({
  stromUrl: 'http://api.test/strom', flowId: `f-${side}`, state: 'playing', group: side === 'a' ? 'g1' : 'g1-prv', side, onAir: 'a', programUrl: null, strip: null,
  sources: [], cameras: [{ index: 0, label: 'Cam 1', flowId: 'cam-1' }], clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
})
const status = { running: true, ...flow('a'), prv: flow('b') } as never

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('fetch', async (url: string) => {
    const path = String(url).replace(/^.*\/api\/v1/, '')
    const body = path === '/graphics' ? [{ id: 'gfx-1', name: 'Score bug', address: 'https://graphics.test/score' }] : path === '/replay-sets' ? [{ id: 'g1', name: 'G', dsk1: 'gfx-1', createdAt: '' }] : {}
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  })
  installFakeSocket()
  vi.spyOn(replayApi, 'playlistRun').mockResolvedValue({ running: false })
  vi.spyOn(replayApi, 'replayStatus').mockResolvedValue(status)
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the DSK buttons of a running replay (#340)', () => {
  it('shows a button for a loaded layer, lit as the shared state says, and sends a click over the socket', async () => {
    render(<RunningReplay groupId="g1" title="G" status={status} fallback={null} onStatus={() => {}} />)
    const socket = FakeWebSocket.last()
    expect(screen.queryByRole('button', { name: /DSK/ })).toBeNull()
    act(() => {
      socket.open()
      socket.receive({ type: 'snapshot', seq: 1, state: { ...sharedState(), graphics: { dsk1: { loaded: true, on: false }, dsk2: { loaded: false, on: false } } } })
    })
    const button = () => screen.getByRole('button', { name: /DSK 1/ }) as HTMLButtonElement
    expect(await screen.findByText('Score bug')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /DSK 2/ })).toBeNull()
    expect(button().disabled).toBe(false)
    expect(button().getAttribute('aria-pressed')).toBe('false')
    // Another window turned it on, then off again.
    act(() => socket.receive({ type: 'change', seq: 2, changes: [{ path: 'graphics.dsk1.on', value: true }] }))
    expect(button().getAttribute('aria-pressed')).toBe('true')
    act(() => socket.receive({ type: 'change', seq: 3, changes: [{ path: 'graphics.dsk1.on', value: false }] }))
    expect(button().getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(button())
    expect(socket.sent.filter((m) => m.cmd === 'dsk')).toEqual([expect.objectContaining({ layer: 1, enabled: true })])
  })
})
