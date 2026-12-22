// #274 (ADR-0025): the set speed of each screen is the replay's. The wiring between the shared state and the dial is in RunningReplay,
// so this renders it, with the real replay page, on a fake shared socket: the dial follows the replay and writes to it.
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  // Paused: a player that is live would hold the dial's readout at 100 %, and the socket is what is under test.
  const c = fakeReplayClient(makeView({ motion: { live: false, speed: 0 } })).client
  return { useReplayApi: () => ({ version: 2, features: [] }), useReplayClient: () => c, useOptionalReplayClient: () => c, useReplayView: (x: { getView: () => unknown }) => x.getView() }
})

import { FakeWebSocket, installFakeSocket, sharedState } from '../lib/replayShared/fakeSocket'
import { s2p } from '../replayPage/faderMath'
import { resetOverlays } from '../replayPage/overlays/overlayStore'
import type { PanelId } from '../replayPage/panelsLogic'
import { RunningReplay } from './RunningReplay'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

let request: ReturnType<typeof vi.fn>
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('open-replay.replay.view', 'both')
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  request = vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', request)
  installFakeSocket()
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Group = 'a' | 'b'
type Screen = 'pgm' | 'prv'

/** The running replay with group `onAir` on PGM, its socket open and its first state received. */
function open(onAir: Group, panel?: PanelId) {
  const other: Group = onAir === 'a' ? 'b' : 'a'
  const flow = (side: Group) => ({
    stromUrl: 'http://api.test/strom', flowId: `f-${side}`, state: 'playing', group: side === 'a' ? 'g1' : 'g1-prv', side, onAir, programUrl: null, strip: null,
    sources: [], cameras: [], clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
  })
  const status = { running: true, ...flow(onAir), prv: flow(other) } as never
  const { container } = render(<RunningReplay groupId="g1" title="G" panel={panel} status={status} fallback={null} onStatus={() => {}} />)
  const socket = FakeWebSocket.last()
  const state = sharedState({ onAir, active: 'pgm' })
  state.screens.pgm.side = onAir
  state.screens.prv.side = other
  act(() => {
    socket.open()
    socket.receive({ type: 'snapshot', seq: 1, state })
  })
  let seq = 1
  const change = (path: string, value: unknown) => act(() => socket.receive({ type: 'change', seq: ++seq, changes: [{ path, value }] }))
  const fader = () => container.querySelector<HTMLElement>('#fader')!
  /** The screen the dial is for and the step its cap is on. */
  const dial = () => ({ screen: fader().title.slice(0, 3).toLowerCase(), speed: Number(container.querySelector<HTMLElement>('.tk.on')?.dataset.d) })
  /** Press and let go on the dial at a step, in percent. */
  const move = async (percent: number) => {
    const el = fader()
    // 228 px tall with 14 px at each end: 200 px of travel.
    el.getBoundingClientRect = () => ({ top: 0, bottom: 228, height: 228, left: 0, right: 72, width: 72, x: 0, y: 0, toJSON: () => ({}) })
    const at = { clientY: 214 - s2p(percent) * 2, button: 0, pointerId: 1 }
    fireEvent.pointerDown(el, at)
    fireEvent.pointerUp(el, at)
    await act(async () => {})
  }
  /** Every write of a set speed, over the socket or over REST. */
  const written = () => [...socket.sent.filter((m) => m.cmd === 'set_speed'), ...request.mock.calls.filter(([url]) => String(url).includes('set-speed'))]
  return { change, dial, move, written }
}

describe.each<Group>(['a', 'b'])('the dial is the replay\'s, with group %s on air', (onAir) => {
  it.each<Screen>(['pgm', 'prv'])('a change of %s\'s set speed from elsewhere moves the dial', async (screen) => {
    const page = open(onAir)
    await page.change('activeScreen', screen)
    expect(page.dial()).toEqual({ screen, speed: 100 })
    page.change(`screens.${screen}.setSpeed`, 0.25)
    expect(page.dial()).toEqual({ screen, speed: 25 })
    expect(page.written()).toEqual([])
  })

  it.each<Screen>(['pgm', 'prv'])('moving the dial on %s sends set_speed for that screen', async (screen) => {
    const page = open(onAir)
    page.change('activeScreen', screen)
    await page.move(50)
    expect(page.dial()).toEqual({ screen, speed: 50 })
    expect(page.written()).toMatchObject([{ cmd: 'set_speed', screen, speed: 0.5 }])
  })
})

describe('a popped-out window keeps its own dial', () => {
  it('does not follow the replay\'s set speed and does not write one', async () => {
    const page = open('a', 'speed')
    const { screen } = page.dial()
    // Both screens, so this holds whichever one the window shows.
    page.change('screens.pgm.setSpeed', 0.25)
    page.change('screens.prv.setSpeed', 0.25)
    expect(page.dial()).toEqual({ screen, speed: 100 })
    await page.move(50)
    expect(page.dial()).toEqual({ screen, speed: 50 })
    expect(page.written()).toEqual([])
  })
})
