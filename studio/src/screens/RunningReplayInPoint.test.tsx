// #277 (ADR-0025): the waiting In point is the replay's. Two clients, one after the other, on a fake shared socket each: what the first sends is
// what the replay pushes to the second. The wiring is in RunningReplay, so this renders it with the real replay page.
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { saveClip, send } = vi.hoisted(() => ({ saveClip: vi.fn(), send: vi.fn() }))

vi.mock('../state/store', () => ({
  actions: { setCameras: vi.fn(), settled: vi.fn(async () => {}), saveClip },
  loadLibrary: vi.fn(),
  useData: () => ({ clips: [], marks: [], playlists: [], tally: false, library: { status: 'loading' }, settings: { markTags: [] }, outputs: [] }),
}))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../lib/meters/useProgramMeters', () => ({ useProgramMeters: () => null }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
vi.mock('../lib/replayV3/useReplayV3', async () => {
  const { fakeReplayClient, makeView } = await import('../replayPage/testView')
  const c = { ...fakeReplayClient(makeView({ motion: { live: false, speed: 0 } })).client, send }
  return { useReplayApi: () => ({ version: 2, features: [] }), useReplayClient: () => c, useOptionalReplayClient: () => c, useReplayView: (x: { getView: () => unknown }) => x.getView() }
})

import { FakeWebSocket, installFakeSocket, sharedState } from '../lib/replayShared/fakeSocket'
import { resetOverlays } from '../replayPage/overlays/overlayStore'
import { RunningReplay } from './RunningReplay'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

const IN = '1800000000000000000'
const OUT = '1800000005000000000'
let playhead = IN
type View = 'prv' | 'pgm'
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } })))
  installFakeSocket()
  saveClip.mockReset().mockResolvedValue({ number: 1 })
  send.mockReset().mockImplementation(async (cmd: { cmd: string }) => ({ motion: null, clientRef: null, mark: cmd.cmd === 'mark' ? { at: { t: playhead, utc: null }, frame: null } : null }))
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

function open(inPoint: { t: string; at: number } | null = null) {
  const flow = (side: 'a' | 'b') => ({
    stromUrl: 'http://api.test/strom', flowId: `f-${side}`, state: 'playing', group: side === 'a' ? 'g1' : 'g1-prv', side, onAir: 'a', programUrl: null, strip: null,
    sources: [], cameras: [{ index: 0, label: 'Cam 1', flowId: 'cam-1' }], clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
  })
  const status = { running: true, ...flow('a'), prv: flow('b') } as never
  const { container } = render(<RunningReplay groupId="g1" title="G" status={status} fallback={null} onStatus={() => {}} />)
  const socket = FakeWebSocket.last()
  act(() => {
    socket.open()
    socket.receive({ type: 'snapshot', seq: 1, state: sharedState({ active: 'pgm', inPoint }) })
  })
  let seq = 1
  const receive = (path: string, value: unknown) => act(() => socket.receive({ type: 'change', seq: ++seq, changes: [{ path, value }] }))
  const change = (value: unknown) => receive('inPoint', value)
  // With both screens on view, the buttons are the active screen's: the replay's own value.
  const activate = (screen: View) => receive('activeScreen', screen)
  const button = (id: 'markIn' | 'markOut') => container.querySelector<HTMLElement>(`#${id}`)!
  const press = async (id: 'markIn' | 'markOut') => {
    fireEvent.click(button(id))
    await act(async () => {})
  }
  const shown = () => button('markIn').className === 'set'
  return { socket, change, activate, press, shown }
}

// The view decides whose Mark In and Mark Out the buttons are: PRV and PGM each have their own marking, both wired to the one shared In.
describe.each(['prv', 'pgm'] as const)('the waiting In point is the replay\'s (%s)', (view) => {
  beforeEach(() => localStorage.setItem('open-replay.replay.view', view))

  it('an In set on one client is used by Out on another', async () => {
    const one = open()
    await one.press('markIn')
    const sent = one.socket.sent.find((m) => m.cmd === 'set_in_point')!
    expect(sent).toMatchObject({ t: IN, at: 1800000000000 })
    cleanup()

    const two = open({ t: sent.t as string, at: sent.at as number })
    expect(two.shown()).toBe(true)
    playhead = OUT
    await two.press('markOut')
    expect(saveClip).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'g1', streamId: 'cam-1', inT: IN, outT: OUT }))
    playhead = IN
  })

  it('shows an In set elsewhere and drops it when the replay does', () => {
    const page = open()
    expect(page.shown()).toBe(false)
    page.change({ t: IN, at: 1 })
    expect(page.shown()).toBe(true)
    page.change(null)
    expect(page.shown()).toBe(false)
  })

  it('keeps the In it has while the socket is down, and marks Out from it', async () => {
    const page = open({ t: IN, at: 1 })
    act(() => page.socket.drop())
    expect(page.shown()).toBe(true)
    playhead = OUT
    await page.press('markOut')
    expect(saveClip).toHaveBeenCalledWith(expect.objectContaining({ inT: IN, outT: OUT }))
    playhead = IN
  })

  it('shows the In again when the save fails', async () => {
    saveClip.mockRejectedValue(new Error('no'))
    const page = open({ t: IN, at: 1 })
    playhead = OUT
    await page.press('markOut')
    expect(saveClip).toHaveBeenCalled()
    expect(page.shown()).toBe(true)
    playhead = IN
  })
})

describe('the two screens share the one waiting In', () => {
  it.each([
    ['pgm', 'prv'],
    ['prv', 'pgm'],
  ] as const)('an In set on %s is used by Out on %s', async (first, second) => {
    localStorage.setItem('open-replay.replay.view', 'both')
    const page = open()
    page.activate(first)
    await page.press('markIn')
    const sent = page.socket.sent.find((m) => m.cmd === 'set_in_point')!
    page.change({ t: sent.t, at: sent.at }) // the replay tells every client, this one too
    page.activate(second)
    playhead = OUT
    await page.press('markOut')
    expect(saveClip).toHaveBeenCalledWith(expect.objectContaining({ inT: IN, outT: OUT }))
    playhead = IN
  })
})
