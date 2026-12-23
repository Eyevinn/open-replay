// #302 (ADR-0025): a playlist run started elsewhere shows on this page. The shared socket is a fake one, the REST run a spy; the wiring is in
// RunningReplay, so this renders it with the real replay page and the Playlist tab.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { duplicateItem, addItemAfter, data } = vi.hoisted(() => {
  const ns = (s: number) => String(1_800_000_000_000_000_000n + BigInt(s) * 1_000_000_000n)
  const clip = (n: number) => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(n * 100), outT: ns(n * 100 + 10), at: 0, durationMs: 10_000, tags: [] })
  const entry = (n: number) => ({ entryId: `e${n}`, clipId: `clip:${n}`, speed: 1, audio: true })
  return {
    duplicateItem: vi.fn(async () => {}),
    addItemAfter: vi.fn(async () => {}),
    data: {
      clips: [clip(1), clip(2)],
      playlists: [{ id: 'p1', name: 'Highlights', groupId: 'g1', items: [entry(1), entry(2)], autoPlay: false, endAction: 'freeze' }],
      marks: [], tally: false, library: { status: 'ok' }, settings: { markTags: [] }, outputs: [], openPlaylists: {},
    },
  }
})

vi.mock('../state/store', () => ({
  actions: { setCameras: vi.fn(), settled: vi.fn(async () => {}), duplicateItem, addItemAfter, addClipAngle: (id: string) => ({ clip: { id: `${id}-angle` }, saved: Promise.resolve({ name: 'x' }) }), openPlaylist: vi.fn(), createPlaylist: vi.fn() },
  loadLibrary: vi.fn(),
  useData: () => data,
}))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../lib/meters/useProgramMeters', () => ({ useProgramMeters: () => null }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
vi.mock('../lib/replayV3/useReplayV3', async () => {
  const { fakeReplayClient, makeView } = await import('../replayPage/testView')
  const c = { ...fakeReplayClient(makeView({ motion: { live: false, speed: 0 } })).client }
  return { useReplayApi: () => ({ version: 2, features: [] }), useReplayClient: () => c, useOptionalReplayClient: () => c, useReplayView: (x: { getView: () => unknown }) => x.getView() }
})

import * as replayApi from '../lib/replayApi'
import { FakeWebSocket, installFakeSocket, sharedState } from '../lib/replayShared/fakeSocket'
import { resetOverlays } from '../replayPage/overlays/overlayStore'
import { RunningReplay } from './RunningReplay'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

/** The run the API has, by screen id: `g1` is PGM, `g1-prv` is PRV. */
let rest: Record<string, replayApi.PlaylistRun>
let reads: string[]
let play: ReturnType<typeof vi.spyOn>
let stop: ReturnType<typeof vi.spyOn>

const running = (over: Partial<replayApi.PlaylistRun> = {}): replayApi.PlaylistRun => ({ running: true, state: 'running', playlistId: 'p1', entryId: 'e1', index: 0, total: 2, round: 0, playhead: { entryElapsedMs: 3000, entryRemainingMs: 7000, playlistRemainingMs: 17_000 }, ...over })
const shared = (r: replayApi.PlaylistRun) => ({ playlistId: r.playlistId!, state: r.state!, entryId: r.entryId ?? null, index: r.index ?? null, total: r.total ?? 0 })

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('open-replay.replay.sideTab', 'playlist')
  localStorage.setItem('open-replay.replay.view', 'both') // both screens on view, so the active one is the selected one
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } })))
  installFakeSocket()
  duplicateItem.mockClear()
  addItemAfter.mockClear()
  rest = { g1: { running: false }, 'g1-prv': { running: false } }
  reads = []
  vi.spyOn(replayApi, 'playlistRun').mockImplementation(async (g) => (reads.push(g), rest[g]!))
  play = vi.spyOn(replayApi, 'playPlaylist').mockImplementation(async (g) => (rest[g] = running()))
  stop = vi.spyOn(replayApi, 'stopPlaylist').mockImplementation(async (g) => (rest[g] = { running: false, state: 'stopped' }))
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function open(active: 'pgm' | 'prv', { connect = true } = {}) {
  const flow = (side: 'a' | 'b') => ({
    stromUrl: 'http://api.test/strom', flowId: `f-${side}`, state: 'playing', group: side === 'a' ? 'g1' : 'g1-prv', side, onAir: 'a', programUrl: null, strip: null,
    sources: [], cameras: [{ index: 0, label: 'Cam 1', flowId: 'cam-1' }, { index: 1, label: 'Cam 2', flowId: 'cam-2' }], clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
  })
  const status = { running: true, ...flow('a'), prv: flow('b') } as never
  render(<RunningReplay groupId="g1" title="G" status={status} fallback={null} onStatus={() => {}} />)
  let seq = 0
  const connectWith = (over: Parameters<typeof sharedState>[0] = {}) => {
    const socket = FakeWebSocket.last()
    act(() => {
      socket.open()
      socket.receive({ type: 'snapshot', seq: ++seq, state: sharedState({ active, ...over }) })
    })
  }
  if (connect) connectWith()
  /** The replay says the run on a screen changed, and the API answers for it. */
  const runs = (screenOf: 'pgm' | 'prv', r: replayApi.PlaylistRun) => {
    rest[screenOf === 'pgm' ? 'g1' : 'g1-prv'] = r
    act(() => FakeWebSocket.last().receive({ type: 'change', seq: ++seq, changes: [{ path: `screens.${screenOf}.playlist`, value: r.running ? shared(r) : null }] }))
  }
  return { runs, connectWith }
}

const rows = () => [...document.querySelectorAll<HTMLElement>('.prow')]
const nowRows = () => rows().flatMap((r, i) => (r.classList.contains('now') ? [i] : []))
const playBtn = () => document.querySelector<HTMLElement>('#playPl')!
const played = () => document.querySelector('.tfoot [data-k="played"]')?.textContent
const left = () => document.querySelector('.tfoot [data-k="left"]')?.textContent
const shows = (row: number) => waitFor(() => expect(nowRows()).toEqual([row]))
const idle = () => waitFor(() => expect(playBtn().textContent).toContain('Play playlist'))

describe.each(['pgm', 'prv'] as const)('a run started elsewhere, on the selected screen (%s)', (at) => {
  it('shows the playing row, Played, Left and Stop, then pause, the wait, the next entry and the end', async () => {
    const page = open(at)
    await act(async () => {})
    expect(nowRows()).toEqual([])
    page.runs(at, running())
    await shows(0)
    expect(playBtn().textContent).toContain('Stop')
    expect([played(), left()]).toEqual(['00:03', '00:17'])
    page.runs(at, running({ state: 'paused' }))
    await waitFor(() => expect(rows()[0]!.classList.contains('paused')).toBe(true))
    page.runs(at, running({ state: 'held' }))
    await waitFor(() => expect(rows()[0]!.querySelector('.pp')).toBeNull())
    expect(nowRows()).toEqual([0])
    page.runs(at, running({ entryId: 'e2', index: 1 }))
    await shows(1)
    page.runs(at, { running: false, state: 'finished', playlistId: 'p1', entryId: 'e2', index: 1, total: 2 })
    await idle()
    expect(nowRows()).toEqual([])
    expect(played()).toBe('00:20')
  })

  it('shows a failure', async () => {
    const page = open(at)
    page.runs(at, running())
    await shows(0)
    page.runs(at, { running: false, state: 'failed', playlistId: 'p1', error: 'Strom lost the source.' })
    await waitFor(() => expect(document.querySelector('.failnote')?.textContent).toBe('Strom lost the source.'))
    await idle()
  })
})

describe('a run on the other screen than the selected one', () => {
  it.each([
    ['prv', 'pgm', 'g1'],
    ['pgm', 'prv', 'g1-prv'],
  ] as const)('with %s selected, a run on %s shows, and Stop stops it there', async (selected, on, id) => {
    const page = open(selected)
    page.runs(on, running())
    await shows(0)
    expect(playBtn().textContent).toContain('Stop')
    await act(async () => void fireEvent.click(playBtn()))
    expect(stop).toHaveBeenCalledWith(id, 'a')
    page.runs(on, { running: false, state: 'stopped' })
    await idle()
  })

  it('shows its end and its failure', async () => {
    const page = open('prv')
    page.runs('pgm', running())
    await shows(0)
    page.runs('pgm', { running: false, state: 'failed', playlistId: 'p1', error: 'Gone.' })
    await waitFor(() => expect(document.querySelector('.failnote')?.textContent).toBe('Gone.'))
  })

  it('Play after that run has ended starts on the selected screen', async () => {
    const page = open('prv')
    page.runs('pgm', running())
    await shows(0)
    page.runs('pgm', { running: false, state: 'finished', playlistId: 'p1', index: 1, total: 2 })
    await idle()
    fireEvent.click(playBtn())
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1))
    expect(play.mock.calls[0]![0]).toBe('g1-prv')
    await shows(0)
  })

  it('Duplicate puts the row at the end', async () => {
    const page = open('prv')
    page.runs('pgm', running())
    await shows(0)
    fireEvent.click(rows()[0]!.querySelector('[data-a="dup"]')!)
    expect(duplicateItem).toHaveBeenCalledWith('p1', 0, true)
  })

  it('Add another angle puts the row at the end', async () => {
    const page = open('prv')
    page.runs('pgm', running())
    await shows(0)
    fireEvent.click(rows()[0]!.querySelector('.angbtn')!)
    await act(async () => void fireEvent.click(screen.getByText('+ Add another angle')))
    expect(addItemAfter).toHaveBeenCalledWith('p1', 0, 'clip:1-angle', true)
  })

  it('a Take moves the run to the other screen and it stays shown', async () => {
    const page = open('pgm')
    page.runs('pgm', running())
    await shows(0)
    rest['g1-prv'] = rest['g1']!
    rest.g1 = { running: false }
    page.runs('prv', rest['g1-prv'])
    act(() => FakeWebSocket.last().receive({ type: 'change', seq: 4, changes: [{ path: 'screens.pgm.playlist', value: null }] }))
    await waitFor(() => expect(reads.at(-1)).toBe('g1-prv'))
    expect(nowRows()).toEqual([0])
    expect(playBtn().textContent).toContain('Stop')
  })
})

describe('a page opened or reconnected during a run', () => {
  it('shows the run of the first snapshot', async () => {
    rest.g1 = running()
    const page = open('prv', { connect: false })
    page.connectWith({ pgmRun: shared(running()) })
    await shows(0)
  })

  it('shows a run that started while the socket was down', async () => {
    const page = open('prv')
    await act(async () => {})
    act(() => FakeWebSocket.last().drop())
    rest['g1-prv'] = running({ entryId: 'e2', index: 1 })
    await waitFor(() => expect(FakeWebSocket.all).toHaveLength(2), { timeout: 3000 })
    page.connectWith({ prvRun: shared(rest['g1-prv']) })
    await shows(1)
  })

  it('without the socket the page reads the run of the selected screen once, as before', async () => {
    open('prv', { connect: false })
    await act(async () => void (await new Promise((r) => setTimeout(r, 1200))))
    expect(reads).toEqual(['g1-prv'])
  })
})
