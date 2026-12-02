// #20: Play playlist always runs on PGM's clip player, cut to program, whichever screen is selected. The wiring is in RunningReplay,
// so this renders it with a fake replay client and checks the call the playlist makes.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeReplayClient } from '../replayPage/testView'

const T = [true, true, false, false]
const lists = [{ id: 'p1', name: 'List', groupId: 'g1', autoPlay: true, endAction: 'freeze', items: [{ clipId: 'clip:1', speed: 1, audioTracks: T }, { clipId: 'clip:2', speed: 1, audioTracks: T }] }]
const clips = [1, 2].map((n) => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: '1000000000000', outT: '1005000000000', at: 0, durationMs: 5000, tags: [] }))

vi.mock('../state/store', () => ({
  actions: { setCameras: vi.fn(), settled: vi.fn(async () => {}), openPlaylist: vi.fn(), createPlaylist: vi.fn(), renameClip: vi.fn(), deleteClip: vi.fn(), updateClip: vi.fn(), saveClip: vi.fn() },
  loadLibrary: vi.fn(),
  useData: () => ({ clips, marks: [], playlists: lists, tally: false, library: { status: 'loading' }, settings: { markTags: [] }, outputs: [] }),
}))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
vi.mock('../lib/replayV3/useReplayV3', async () => {
  const { fakeReplayClient } = await import('../replayPage/testView')
  const c = fakeReplayClient().client
  return { useReplayApi: () => ({ version: 2, features: [] }), useReplayClient: () => c, useOptionalReplayClient: () => c, useReplayView: (x: { getView: () => unknown }) => x.getView() }
})

import * as replayApi from '../lib/replayApi'
import { RunningReplay } from './RunningReplay'
import { resetOverlays } from '../replayPage/overlays/overlayStore'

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

// Clip players A and B are mixer inputs 3 and 4; `program` says which one is on air.
const status = (program: number) =>
  ({
    running: true,
    stromUrl: 'http://api.test/strom',
    flowId: 'f1',
    state: 'playing',
    group: 'g1',
    previewUrl: '',
    programUrl: null,
    sources: [],
    cameras: [],
    previewCamera: null,
    clipPlayers: [{ player: 'a', index: 3 }, { player: 'b', index: 4 }],
    mixer: { program, preview: program === 3 ? 4 : 3 },
    liveMarginMs: 1000,
    srtUri: null,
    outdated: false,
  }) as never

const open = (program: number) => {
  const { container } = render(<RunningReplay groupId="g1" title="G" status={status(program)} fallback={null} onStatus={() => {}} />)
  return container
}
const playButton = () => screen.getByRole('button', { name: /^Play playlist/ })

describe('Play playlist goes to PGM (#20)', () => {
  it.each(['vid', 'vid2'] as const)('with the screen %s selected it runs on clip player A, cut to program, not in preview', async (id) => {
    const c = open(0)
    fireEvent.pointerDown(c.querySelector(`#${id}`)!)
    await act(async () => {})
    fireEvent.click(playButton())
    await act(async () => {})
    expect(playPlaylist).toHaveBeenCalledTimes(1)
    const [, , player, opts] = playPlaylist.mock.calls[0] as unknown as [string, string, string, Record<string, unknown>]
    expect(player).toBe('a')
    expect(opts).toMatchObject({ program: true })
    expect(opts.preview).not.toBe(true)
  })

  it('after a Take (B on program) both screens run it on B', async () => {
    const c = open(4)
    for (const id of ['vid2', 'vid']) {
      fireEvent.pointerDown(c.querySelector(`#${id}`)!)
      await act(async () => {})
      fireEvent.click(playButton())
      await act(async () => {})
    }
    const players = (playPlaylist.mock.calls as unknown[][]).map((x) => [x[2], (x[3] as { program?: boolean }).program])
    expect(players).toEqual([['b', true], ['b', true]])
  })
})
