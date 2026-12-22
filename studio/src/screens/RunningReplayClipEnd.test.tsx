// #278 (ADR-0025): "At clip end" is the replay set's. Two clients, one after the other, on a fake shared socket each: what the first sends is
// what the replay pushes to the second. The wiring is in RunningReplay, so this renders it with the real replay page.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { calls } = vi.hoisted(() => ({ calls: [] as { url: string; method: string; body: unknown }[] }))

vi.mock('../state/store', () => ({
  actions: { setCameras: vi.fn(), settled: vi.fn(async () => {}) },
  loadLibrary: vi.fn(),
  useData: () => ({ clips: [], marks: [], playlists: [], tally: false, library: { status: 'loading' }, settings: { markTags: [] }, outputs: [] }),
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
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  calls.length = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return new Response('{}', { headers: { 'content-type': 'application/json' } })
    }),
  )
  installFakeSocket()
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

function open(clipEndAction?: 'freeze' | 'loop' | 'live') {
  const flow = (side: 'a' | 'b') => ({
    stromUrl: 'http://api.test/strom', flowId: `f-${side}`, state: 'playing', group: side === 'a' ? 'g1' : 'g1-prv', side, onAir: 'a', programUrl: null, strip: null,
    sources: [], cameras: [{ index: 0, label: 'Cam 1', flowId: 'cam-1' }], clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
  })
  const status = { running: true, ...flow('a'), prv: flow('b') } as never
  render(<RunningReplay groupId="g1" title="G" status={status} fallback={null} onStatus={() => {}} />)
  const socket = FakeWebSocket.last()
  const select = () => screen.getByLabelText('At clip end') as HTMLSelectElement
  let seq = 1
  const connect = () =>
    act(() => {
      socket.open()
      socket.receive({ type: 'snapshot', seq, state: sharedState({ clipEndAction }) })
    })
  const change = (value: string) => act(() => socket.receive({ type: 'change', seq: ++seq, changes: [{ path: 'clipEndAction', value }] }))
  return { socket, select, connect, change }
}

describe('At clip end is the replay\'s (#278)', () => {
  it('a choice on one client is what another shows', () => {
    const one = open()
    one.connect()
    expect(one.select().value).toBe('freeze')
    fireEvent.change(one.select(), { target: { value: 'loop' } })
    expect(one.select().value).toBe('loop')
    const sent = one.socket.sent.find((m) => m.cmd === 'clip_end_action')!
    expect(sent).toMatchObject({ endAction: 'loop' })
    cleanup()

    const two = open(sent.endAction as 'loop')
    two.connect()
    expect(two.select().value).toBe('loop')
  })

  it('follows a change made elsewhere, and is not kept in the browser', () => {
    const page = open('live')
    expect(page.select().value).toBe('freeze') // before the first snapshot: the server's default
    page.connect()
    expect(page.select().value).toBe('live')
    page.change('loop')
    expect(page.select().value).toBe('loop')
    expect(localStorage.getItem('open-replay-studio.v2') ?? '').not.toContain('loop')
  })

  it('is set over REST while the socket is down', async () => {
    const page = open()
    page.connect()
    act(() => page.socket.drop())
    fireEvent.change(page.select(), { target: { value: 'live' } })
    await act(async () => {})
    expect(page.select().value).toBe('live')
    expect(calls).toContainEqual({ url: expect.stringContaining('/replay-sets/g1/clip-end-action'), method: 'PUT', body: { endAction: 'live' } })
  })

  it('is put back when the replay refuses it', async () => {
    const page = open()
    page.connect()
    fireEvent.change(page.select(), { target: { value: 'loop' } })
    const sent = page.socket.sent.find((m) => m.cmd === 'clip_end_action')!
    await act(async () => page.socket.receive({ type: 'error', seq: sent.seq, status: 404, code: 'not_found', error: 'not found' }))
    expect(page.select().value).toBe('freeze')
  })
})
