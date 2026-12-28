import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { running, apiVersion, saved } = vi.hoisted(() => {
  // A replay is one flow with two groups (ADR-0019): the PGM screen's status, with the PRV screen's under `prv`.
  const flow = {
    stromUrl: 'http://api.test/strom',
    flowId: 'f1',
    state: 'playing',
    group: 'g1',
    side: 'a' as const,
    onAir: 'a' as const,
    programUrl: null,
    strip: null,
    sources: [],
    cameras: [],
    clipPlayers: [],
    mixer: { program: 0 },
    liveMarginMs: 1000,
    srtUri: null,
    outdated: false,
  }
  const running = { running: true as const, ...flow, prv: { ...flow, flowId: 'f1p', group: 'g1-prv', side: 'b' as const } }
  return { running, apiVersion: { v: 2 as 1 | 2 | undefined }, saved: { uri: undefined as string | undefined } }
})

vi.mock('../lib/replayApi', () => ({
  prvGroupOf: (g: string) => `${g}-prv`,
  replayStatus: vi.fn().mockResolvedValue(running),
  stopReplay: vi.fn(),
  playlistRun: vi.fn().mockResolvedValue({ running: false }),
}))
vi.mock('../lib/replaySetsApi', async (orig) => ({ ...(await orig<typeof import('../lib/replaySetsApi')>()), startReplay: vi.fn(), takeReplay: vi.fn(), setActiveScreen: vi.fn().mockResolvedValue({}) }))
vi.mock('../lib/replayV3/useReplayV3', () => {
  // One client with one view, as the real hook gives: a new object on every render would resubscribe every screen on every render.
  const view = { connected: true, motion: { speed: null, live: null, cue: null, ramping: false, ramp: null, cursor: null }, onAir: { behindLiveMs: null, behindLiveEstimateMs: null, ageMs: null }, range: { start: null, liveEdge: null, liveEdgeEstimate: null, end: null }, liveMargin: { ms: null, source: null }, grid: { outputFrameNs: null, sourceFrameNs: null } }
  const client = { subscribe: () => () => {}, getView: () => view, setRoute: () => {} }
  return {
    useReplayApi: () => (apiVersion.v ? { version: apiVersion.v, features: [] } : undefined),
    useOptionalReplayClient: () => null,
    useReplayClient: () => client,
    useReplayView: (c: { getView: () => unknown }) => c.getView(),
  }
})
vi.mock('../state/store', () => ({
  actions: { setCameras: () => {} },
  loadLibrary: vi.fn(),
  useData: () => ({ settings: {}, marks: [], clips: [], playlists: [], library: { status: 'loading' }, sets: [{ id: 'g1', name: 'Semi-final', gateway: 'tams.test', selector: { kind: 'tags', tags: ['a=b'] }, cameras: {}, ...(saved.uri ? { outputUri: saved.uri } : {}), createdAt: '' }], setsState: { status: 'ok', error: '' }, outputs: [{ id: 'o1', name: 'Slot 1', uri: 'srt://127.0.0.1:5031?mode=caller' }] }),
}))

import { getOverlayState, resetOverlays } from '../replayPage/overlays/overlayStore'
import { Replay } from './Replay'
import { resetOwnTake } from '../lib/ownTake'
import { FakeWebSocket, installFakeSocket, sharedState } from '../lib/replayShared/fakeSocket'
import { replayStatus, stopReplay } from '../lib/replayApi'
import { ApiError } from '../lib/api'
import { StartRefused, setActiveScreen, startReplay, takeReplay } from '../lib/replaySetsApi'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

beforeEach(() => {
  localStorage.setItem('open-replay.replay.view', 'both')
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  apiVersion.v = 2
  saved.uri = undefined
  resetOwnTake()
})
afterEach(() => {
  cleanup()
  // A dialog one test opened must not be there for the next (the overlay store is shared by the whole file).
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

describe('a replay changed from elsewhere while the page is open', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
  afterEach(() => vi.useRealTimers())

  it('says the replay was stopped and offers to start it again', async () => {
    vi.mocked(replayStatus).mockResolvedValue(running)
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    vi.mocked(replayStatus).mockResolvedValue({ running: false })
    vi.advanceTimersByTime(3100)
    expect(await screen.findByText(/This replay was stopped/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start replay' })).toBeTruthy()
    vi.mocked(replayStatus).mockResolvedValue(running)
  })

  it('ignores a poll that began before Stop: its stale "running" does not bring the replay page back', async () => {
    vi.mocked(replayStatus).mockResolvedValue(running)
    vi.mocked(stopReplay).mockResolvedValue({ running: false })
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    // A poll goes out and has not answered yet.
    let answer: (v: typeof running) => void = () => {}
    vi.mocked(replayStatus).mockReturnValueOnce(new Promise((r) => (answer = r)) as never)
    vi.advanceTimersByTime(3100)
    await waitFor(() => expect(vi.mocked(replayStatus).mock.calls.length).toBeGreaterThan(1))
    // Stop is pressed meanwhile and goes through.
    fireEvent.click(screen.getByRole('button', { name: 'Stop replay' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop replay' }))
    expect(await screen.findByRole('button', { name: 'Start replay' })).toBeTruthy()
    // The old answer arrives: still running as far as it knew.
    answer(running)
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByRole('button', { name: 'Start replay' })).toBeTruthy()
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('moves to the new flow when the replay was restarted, without a notice of being stopped', async () => {
    vi.mocked(replayStatus).mockResolvedValue(running)
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    vi.mocked(replayStatus).mockResolvedValue({ ...running, flowId: 'f2' })
    vi.advanceTimersByTime(3100)
    await waitFor(() => expect(vi.mocked(replayStatus).mock.calls.length).toBeGreaterThan(1))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByText(/This replay was stopped/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Stop replay' })).toBeTruthy()
    vi.mocked(replayStatus).mockResolvedValue(running)
  })

  it('does not call a failed status read a stop', async () => {
    vi.mocked(replayStatus).mockResolvedValue(running)
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    vi.mocked(replayStatus).mockRejectedValue(new Error('backend down'))
    vi.advanceTimersByTime(3100)
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByText(/This replay was stopped/)).toBeNull()
    vi.mocked(replayStatus).mockResolvedValue(running)
  })
})

describe('the replay route while a replay runs', () => {
  it('shows the new page instead of the earlier operator screen', async () => {
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Semi-final')
    expect(screen.queryByText('earlier operator screen')).toBeNull()
    expect(screen.getByRole('button', { name: 'Stop replay' })).toBeTruthy() // #38
    expect(screen.getByRole('button', { name: 'Restart replay' })).toBeTruthy()
  })

  it('says so, and points to the group screen, when Strom has only the first replay API', async () => {
    apiVersion.v = 1
    render(<Replay groupId="g1" />)
    await waitFor(() => expect(screen.getByText(/only the first replay API/)).toBeTruthy())
    expect(screen.getByRole('link', { name: "the replay's screen" }).getAttribute('href')).toBe('#/groups/g1')
    expect(screen.queryByText('Stop replay')).toBeNull()
  })

  it('Stop replay in the header ends the replay and shows the start screen (#38)', async () => {
    vi.mocked(stopReplay).mockResolvedValue({ running: false })
    render(<Replay groupId="g1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop replay' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop replay' }))
    expect(await screen.findByRole('button', { name: 'Start replay' })).toBeTruthy()
    expect(stopReplay).toHaveBeenCalledWith('g1')
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('Restart replay in the header starts again and remounts the page on the new flow (#38)', async () => {
    vi.mocked(replayStatus).mockResolvedValue({ ...running, srtUri: 'srt://127.0.0.1:5031' })
    vi.mocked(startReplay).mockResolvedValue({ ...running, flowId: 'f2', srtUri: 'srt://127.0.0.1:5031' })
    render(<Replay groupId="g1" />)
    const before = await screen.findByRole('heading', { level: 1 })
    fireEvent.click(await screen.findByRole('button', { name: 'Restart replay' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restart replay' }))
    await waitFor(() => expect(startReplay).toHaveBeenCalledWith('g1', 'srt://127.0.0.1:5031'))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).not.toBe(before))
    expect(screen.getByText('Connected')).toBeTruthy()
  })
})

describe('starting a stopped replay', () => {
  const chooseAndStart = async () => {
    vi.mocked(replayStatus).mockResolvedValue({ running: false })
    render(<Replay groupId="g1" />)
    fireEvent.change(await screen.findByLabelText('Send the program to'), { target: { value: 'o1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
  }

  it('starts the replay of the set with the chosen output', async () => {
    vi.mocked(startReplay).mockResolvedValue({ ...running, srtUri: 'srt://127.0.0.1:5031?mode=caller' })
    await chooseAndStart()
    await waitFor(() => expect(startReplay).toHaveBeenCalledWith('g1', 'srt://127.0.0.1:5031?mode=caller'))
    expect(await screen.findByText('Connected')).toBeTruthy()
  })

  it('starts without an output when none is chosen', async () => {
    vi.mocked(startReplay).mockResolvedValue({ ...running, srtUri: null })
    vi.mocked(replayStatus).mockResolvedValue({ running: false })
    render(<Replay groupId="g1" />)
    await screen.findByLabelText('Send the program to')
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    await waitFor(() => expect(startReplay).toHaveBeenCalledWith('g1'))
  })

  it('names each camera that failed the check when the backend refuses the start, and stays on the start screen', async () => {
    vi.mocked(startReplay).mockRejectedValue(
      new StartRefused('The replay was not started: a camera failed the check.', {
        ok: false,
        problems: [],
        cameras: [
          { key: 'video_in_0', label: 'Cam A', flowId: 'f-a', ok: true },
          { key: 'video_in_1', label: 'Cam B', flowId: 'f-b', ok: false, reason: 'no_footage', message: 'The source has no recording yet.' },
        ],
      }),
    )
    await chooseAndStart()
    expect(await screen.findByText('The replay was not started: a camera failed the check.')).toBeTruthy()
    expect(screen.getByText('The source has no recording yet.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start replay' })).toBeTruthy()
  })

  it('shows the whole reason of a failed start, to its last word (#337)', async () => {
    const message = 'Strom would not start the replay (500): Failed to start flow: Pipeline state change failed: Failed to start: Element failed to change its state; srt_air:srtsink: Could not open resource for writing. (Failed to open SRT: failed to bind socket (reason: Operation not supported: Another socket is already listening on the same port))'
    vi.mocked(startReplay).mockRejectedValue(new ApiError(message, 502, { error: message }))
    await chooseAndStart()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(message)
    expect(alert.textContent).toContain('Another socket is already listening on the same port')
  })

  it('shows the message of a 409 from an old Strom and stays on the start screen, never Running', async () => {
    const message = 'This Strom cannot run a replay yet: its strip switcher has no buses, strip_sets, audio properties. Update Strom to a build with the two-bus strip switcher (buses, strip_sets, audio). Nothing was started.'
    vi.mocked(startReplay).mockRejectedValue(new ApiError(message, 409, { error: message }))
    await chooseAndStart()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(message)
    expect(screen.getByRole('button', { name: 'Start replay' })).toBeTruthy()
    expect(screen.queryByText('Connected')).toBeNull()
  })
})

describe('the output of a stopped replay', () => {
  beforeEach(() => vi.mocked(replayStatus).mockResolvedValue({ running: false }))
  afterEach(() => vi.mocked(replayStatus).mockResolvedValue(running))
  const select = async () => (await screen.findByLabelText('Send the program to')) as HTMLSelectElement

  it('preselects the saved output with the saved address', async () => {
    saved.uri = 'srt://127.0.0.1:5031?mode=caller'
    render(<Replay groupId="g1" />)
    expect((await select()).value).toBe('o1')
    vi.mocked(startReplay).mockResolvedValue({ running: false })
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    await waitFor(() => expect(startReplay).toHaveBeenCalledWith('g1', 'srt://127.0.0.1:5031?mode=caller'))
  })

  it('offers the saved address as an extra option when no output has it', async () => {
    saved.uri = 'srt://elsewhere:9'
    render(<Replay groupId="g1" />)
    const el = await select()
    expect(el.selectedOptions[0]!.textContent).toBe('srt://elsewhere:9')
    expect(el.options).toHaveLength(3)
  })

  it('shows No output when none is saved, and keeps a choice the operator makes', async () => {
    render(<Replay groupId="g1" />)
    const el = await select()
    expect(el.value).toBe('')
    fireEvent.change(el, { target: { value: 'o1' } })
    expect(el.value).toBe('o1')
  })
})

describe('the active screen is the replay\'s (ADR-0025)', () => {
  const act1 = () => ['#vid', '#vid2'].filter((id) => document.querySelector(id)!.classList.contains('act'))
  const socketOpen = async (active: 'pgm' | 'prv') => {
    installFakeSocket()
    vi.mocked(replayStatus).mockResolvedValue(running)
    render(<Replay groupId="g1" />)
    await waitFor(() => expect(FakeWebSocket.all).toHaveLength(1))
    const ws = FakeWebSocket.last()
    expect(ws.url).toMatch(/\/api\/v1\/replay-sets\/g1\/ws$/)
    act(() => {
      ws.open()
      ws.receive({ type: 'snapshot', seq: 1, state: sharedState({ active }) })
    })
    return ws
  }

  it('does not move the strip on opening, and sets the active screen on the replay when a screen is picked (REST while the socket is down)', async () => {
    vi.mocked(replayStatus).mockResolvedValue(running)
    vi.mocked(setActiveScreen).mockClear()
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    expect(setActiveScreen).not.toHaveBeenCalled()
    expect(act1()).toEqual(['#vid2']) // PRV, as always
    fireEvent.pointerDown(document.querySelector('#vid')!) // PGM
    await waitFor(() => expect(setActiveScreen).toHaveBeenCalledWith('g1', 'pgm'))
    expect(act1()).toEqual(['#vid'])
  })
  it('follows another window that moves the active screen, and a click goes out over the socket', async () => {
    const real = await vi.importActual<typeof import('../lib/replaySetsApi')>('../lib/replaySetsApi')
    vi.mocked(setActiveScreen).mockImplementation(real.setActiveScreen)
    const ws = await socketOpen('pgm')
    expect(act1()).toEqual(['#vid'])
    act(() => ws.receive({ type: 'change', seq: 2, changes: [{ path: 'activeScreen', value: 'prv' }] }))
    expect(act1()).toEqual(['#vid2'])
    fireEvent.pointerDown(document.querySelector('#vid')!)
    expect(ws.sent.at(-1)).toMatchObject({ cmd: 'active_screen', screen: 'pgm' })
    expect(act1()).toEqual(['#vid'])
    vi.mocked(setActiveScreen).mockResolvedValue({})
  })
  it('a popped-out window keeps its own: it neither follows nor writes the shared one', async () => {
    installFakeSocket()
    vi.mocked(replayStatus).mockResolvedValue(running)
    render(<Replay groupId="g1" panel="screens" />)
    await waitFor(() => expect(FakeWebSocket.all).toHaveLength(1))
    const ws = FakeWebSocket.last()
    act(() => {
      ws.open()
      ws.receive({ type: 'snapshot', seq: 1, state: sharedState({ active: 'prv' }) })
    })
    const before = act1()
    act(() => ws.receive({ type: 'change', seq: 2, changes: [{ path: 'activeScreen', value: 'pgm' }] }))
    expect(act1()).toEqual(before)
    fireEvent.pointerDown(document.querySelector('#vid2')!)
    expect(ws.sent.filter((m) => m['cmd'] === 'active_screen')).toEqual([])
  })
})

describe('Take (ADR-0019)', () => {
  const swapped = { ...running, onAir: 'b' as const, side: 'b' as const, group: 'g1-prv', prv: { ...running.prv, onAir: 'b' as const, side: 'a' as const, group: 'g1' } }
  // Braces: a hook that returns a function has it called as its cleanup.
  beforeEach(() => {
    vi.mocked(takeReplay).mockReset()
  })
  afterEach(() => {
    vi.mocked(replayStatus).mockResolvedValue(running)
  })

  it('takes, then reads the status again: the screens move to the other groups', async () => {
    vi.mocked(replayStatus).mockResolvedValue(running)
    vi.mocked(takeReplay).mockResolvedValue({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } })
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    const before = vi.mocked(replayStatus).mock.calls.length
    vi.mocked(replayStatus).mockResolvedValue(swapped)
    fireEvent.click(screen.getByRole('button', { name: 'Take' }))
    await waitFor(() => expect(takeReplay).toHaveBeenCalledWith('g1'))
    await waitFor(() => expect(vi.mocked(replayStatus).mock.calls.length).toBeGreaterThan(before))
    // The Take button is there again once it is done.
    await waitFor(() => expect((screen.getByRole('button', { name: 'Take' }) as HTMLButtonElement).disabled).toBe(false))
  })

  it('says so, and reads nothing again, when the Take is refused', async () => {
    vi.mocked(replayStatus).mockResolvedValue(running)
    vi.mocked(takeReplay).mockRejectedValue(new Error('The replay flow is not playing (Paused).'))
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    const before = vi.mocked(replayStatus).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Take' }))
    await waitFor(() => expect(takeReplay).toHaveBeenCalled())
    expect(await screen.findByText(/Could not Take/)).toBeTruthy()
    expect(vi.mocked(replayStatus).mock.calls.length).toBe(before)
    // The button is back after the failure, so the operator can try again.
    await waitFor(() => expect((screen.getByRole('button', { name: 'Take' }) as HTMLButtonElement).disabled).toBe(false))
  })

  describe('the "swapped from somewhere else" notice', () => {
    const notice = 'PGM and PRV were swapped by a Take from somewhere else.'
    const poll = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100)
      })
    }
    beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] }))
    afterEach(() => vi.useRealTimers())

    it('is shown when the poll finds the roles swapped and this page did not Take', async () => {
      vi.mocked(replayStatus).mockResolvedValue(running)
      render(<Replay groupId="g1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      vi.mocked(replayStatus).mockResolvedValue(swapped)
      await poll()
      expect(getOverlayState().toast.text).toBe(notice)
    })

    it('is not shown for this page\'s own Take, which the poll sees land before its answer is handled', async () => {
      vi.mocked(replayStatus).mockResolvedValue(running)
      let done: () => void = () => {}
      vi.mocked(takeReplay).mockReturnValue(new Promise((r) => (done = () => r({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } }))))
      render(<Replay groupId="g1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      fireEvent.click(screen.getByRole('button', { name: 'Take' }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      vi.mocked(replayStatus).mockResolvedValue(swapped) // Strom has swapped; the Take has not answered yet
      await poll()
      expect(getOverlayState().toast.text).toBe('')
      await act(async () => done())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(getOverlayState().toast.text).toBe('')
    })
  })

  it('is taken by the key T too, once, and not again while it runs', async () => {
    vi.mocked(replayStatus).mockResolvedValue(running)
    let done: () => void = () => {}
    vi.mocked(takeReplay).mockReturnValue(new Promise((r) => (done = () => r({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } }))))
    // The key is heard from an effect, which can still be pending when 'Connected' is first in the DOM: render in act, which runs it.
    await act(async () => void render(<Replay groupId="g1" />))
    expect(screen.getByText('Connected')).toBeTruthy()
    fireEvent.keyDown(window, { key: 't' })
    await waitFor(() => expect(takeReplay).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(window, { key: 't' })
    expect(takeReplay).toHaveBeenCalledTimes(1)
    await act(async () => done())
  })
})
