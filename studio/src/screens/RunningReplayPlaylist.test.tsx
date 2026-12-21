// #20: Play playlist always runs on PGM's clip player, cut to program, whichever screen is selected. The wiring is in RunningReplay,
// so this renders it with a fake replay client and checks the call the playlist makes.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeReplayClient } from '../replayPage/testView'

const lists = [{ id: 'p1', name: 'List', groupId: 'g1', autoPlay: true, endAction: 'freeze', items: [{ clipId: 'clip:1', speed: 1, audio: true }, { clipId: 'clip:2', speed: 1, audio: true }] }]
const clips = [1, 2].map((n) => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: '1000000000000', outT: '1005000000000', at: 0, durationMs: 5000, tags: [] }))

vi.mock('../state/store', () => ({
  actions: { setCameras: vi.fn(), settled: vi.fn(async () => {}), openPlaylist: vi.fn(), createPlaylist: vi.fn(), renameClip: vi.fn(), deleteClip: vi.fn(), updateClip: vi.fn(), saveClip: vi.fn() },
  loadLibrary: vi.fn(),
  useData: () => ({ clips, marks: [], playlists: lists, tally: false, library: { status: 'loading' }, settings: { markTags: [] }, outputs: [] }),
}))
vi.mock('../lib/replaySetsApi', async (orig) => ({ ...(await orig<typeof import('../lib/replaySetsApi')>()), setActiveScreen: vi.fn().mockResolvedValue({}) }))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
vi.mock('../lib/replayV3/useReplayV3', async () => {
  const { fakeReplayClient } = await import('../replayPage/testView')
  const c = fakeReplayClient().client
  return { useReplayApi: () => ({ version: 2, features: [] }), useReplayClient: () => c, useOptionalReplayClient: () => c, useReplayView: (x: { getView: () => unknown }) => x.getView() }
})

import * as replayApi from '../lib/replayApi'
import { RunningReplay } from './RunningReplay'
import { getOverlayState, resetOverlays } from '../replayPage/overlays/overlayStore'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

let playPlaylist: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('open-replay.replay.view', 'both')
  localStorage.setItem('open-replay.replay.sideTab', 'playlist')
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  playPlaylist = vi.spyOn(replayApi, 'playPlaylist').mockResolvedValue({ running: true })
  vi.spyOn(replayApi, 'playlistRun').mockResolvedValue({ running: false })
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// Each flow has its own clip player, input 3 of its strip switcher; `pgm` and `prv` say which input is on each flow's program.
const flow = (program: number, id: string, group: string) => ({
  stromUrl: 'http://api.test/strom',
  flowId: id,
  state: 'playing',
  group,
  programUrl: null,
  strip: null,
  sources: [],
  cameras: [],
  clipPlayers: [{ player: 'a', index: 3 }],
  mixer: { program },
  liveMarginMs: 1000,
  srtUri: null,
  outdated: false,
})
const status = (pgm: number, prv = 0) => ({ running: true, ...flow(pgm, 'f1', 'g1'), prv: flow(prv, 'f2', 'g1-prv') }) as never

const view = (mode: 'both' | 'prv' | 'pgm') => localStorage.setItem('open-replay.replay.view', mode)
const toastText = () => getOverlayState().toast.text
const open = (pgm: number, prv = 0) => {
  const { container } = render(<RunningReplay groupId="g1" title="G" status={status(pgm, prv)} fallback={null} onStatus={() => {}} />)
  return container
}
const playButton = () => screen.getByRole('button', { name: /^Play playlist/ })
const run = async (c: HTMLElement, screenId: 'vid' | 'vid2') => {
  fireEvent.pointerDown(c.querySelector(`#${screenId}`)!)
  await act(async () => {})
  fireEvent.click(playButton())
  await act(async () => {})
  return playPlaylist.mock.calls.at(-1) as unknown as [string, string, string, Record<string, unknown>]
}

describe('Play playlist goes to the selected screen\'s own flow (ADR-0013)', () => {
  it('with PGM selected it runs on PGM\'s clip player A, cut to PGM\'s program', async () => {
    const [group, , player, opts] = await run(open(0), 'vid')
    expect(group).toBe('g1')
    expect(player).toBe('a')
    expect(opts).toMatchObject({ program: true })
    expect(opts).not.toHaveProperty('preview')
  })

  it('with PRV selected it runs on PRV\'s clip player A in PRV\'s flow, and PGM\'s flow is not addressed', async () => {
    const [group, , player, opts] = await run(open(0), 'vid2')
    expect(playPlaylist).toHaveBeenCalledTimes(1)
    expect(group).toBe('g1-prv')
    expect(player).toBe('a')
    expect(opts).toMatchObject({ program: true })
  })

  it('uses the selected flow\'s own clip player, flow by flow', async () => {
    const c = open(3, 0) // PGM is on its clip player, PRV on a camera
    expect((await run(c, 'vid'))[0]).toBe('g1')
    expect((await run(c, 'vid'))[2]).toBe('a')
    expect((await run(c, 'vid2'))[0]).toBe('g1-prv')
    expect((await run(c, 'vid2'))[2]).toBe('a')
  })
})

describe('with one screen on view', () => {
  it('PRV only: Play playlist runs on PGM\'s group and player, nothing goes to PRV\'s group, and a notice says so', async () => {
    view('prv')
    open(0)
    fireEvent.click(playButton())
    await act(async () => {})
    expect(playPlaylist).toHaveBeenCalledTimes(1)
    const [group, , player, opts] = playPlaylist.mock.calls[0] as unknown as [string, string, string, Record<string, unknown>]
    expect(group).toBe('g1')
    expect(player).toBe('a')
    expect(opts).toMatchObject({ program: true })
    expect((playPlaylist.mock.calls as unknown[][]).some((x) => x[0] === 'g1-prv')).toBe(false)
    expect(toastText()).toBe('Playing the playlist on PGM')
  })

  it('PRV only: Play playlist from a selected row starts from that row on PGM\'s group, with the same notice', async () => {
    view('prv')
    const c = open(0)
    fireEvent.click(c.querySelector('.prow[data-index="1"] .thumb')!)
    fireEvent.click(playButton())
    await act(async () => {})
    expect(playPlaylist).toHaveBeenCalledTimes(1)
    const [group, , player, opts] = playPlaylist.mock.calls[0] as unknown as [string, string, string, Record<string, unknown>]
    expect(group).toBe('g1')
    expect(player).toBe('a')
    expect(opts).toMatchObject({ startIndex: 1, program: true })
    expect(toastText()).toBe('Playing the playlist on PGM')
  })

  it('PGM only: Play playlist, also from a selected row, goes to PGM with no notice', async () => {
    view('pgm')
    const c = open(0)
    fireEvent.click(playButton())
    await act(async () => {})
    expect(playPlaylist.mock.calls.at(-1)![0]).toBe('g1')
    fireEvent.click(playButton()) // Stop
    await act(async () => {})
    fireEvent.click(c.querySelector('.prow[data-index="1"] .thumb')!)
    fireEvent.click(playButton())
    await act(async () => {})
    expect(playPlaylist.mock.calls.at(-1)![0]).toBe('g1')
    expect(playPlaylist.mock.calls.at(-1)![3]).toMatchObject({ startIndex: 1 })
    expect(toastText()).toBe('')
  })
})
