// #307 (ADR-0015, ADR-0025): the speed dial and the clip's progress around a playlist run. The real replay page inside RunningReplay, on a fake shared
// socket and a spied REST run, so what is sent as `set_speed` and what the Clips tab shows can be read.
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useState, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { data, views } = vi.hoisted(() => {
  const ns = (s: number) => String(1_800_000_000_000_000_000n + BigInt(s) * 1_000_000_000n)
  const clip = (n: number) => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(n * 100), outT: ns(n * 100 + 10), at: 0, durationMs: 10_000, tags: [] })
  const entry = (n: number, speed: number) => ({ entryId: `e${n}`, clipId: `clip:${n}`, speed, audio: true })
  return {
    data: {
      clips: [clip(1), clip(2)],
      playlists: [{ id: 'p1', name: 'Highlights', groupId: 'g1', items: [entry(1, 0.5), entry(2, 0.25)], autoPlay: false, endAction: 'freeze' }],
      marks: [], tally: false, library: { status: 'ok' }, settings: { markTags: [] }, outputs: [], openPlaylists: {},
    },
    /** What the clip player of each group shows, by the group id it connects with; the others are on `idle`. */
    views: { current: {} as Record<string, unknown> },
  }
})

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
      clients.set(o.group, { ...f.client, send: f.send, getView: () => views.current[o.group] ?? idle })
    }
    return clients.get(o.group)
  }
  return { useReplayApi: () => ({ version: 2, features: [] }), useReplayClient: of, useOptionalReplayClient: of, useReplayView: (x: { getView: () => unknown }) => x.getView() }
})

import * as replayApi from '../lib/replayApi'
import { FakeWebSocket, installFakeSocket, sharedState } from '../lib/replayShared/fakeSocket'
import { resetOverlays } from '../replayPage/overlays/overlayStore'
import { makeView } from '../replayPage/testView'
import { RunningReplay } from './RunningReplay'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

type Screen = 'pgm' | 'prv'
type Group = 'a' | 'b'
type Status = ComponentProps<typeof RunningReplay>['status']

const running = (over: Partial<replayApi.PlaylistRun> = {}): replayApi.PlaylistRun => ({ running: true, state: 'running', playlistId: 'p1', entryId: 'e1', index: 0, total: 2, round: 0, playhead: { entryElapsedMs: 3000, entryRemainingMs: 7000, playlistRemainingMs: 17_000 }, ...over })
const ended: replayApi.PlaylistRun = { running: false, state: 'finished', playlistId: 'p1', entryId: 'e2', index: 1, total: 2 }
const shared = (r: replayApi.PlaylistRun) => ({ playlistId: r.playlistId!, state: r.state!, entryId: r.entryId ?? null, index: r.index ?? null, total: r.total ?? 0 })

/** The run the API has, by the screen's id: `g1` is PGM, `g1-prv` is PRV. */
let rest: Record<string, replayApi.PlaylistRun>
/** True: the run cannot be read, as when the network is gone. */
let offline: boolean
let request: ReturnType<typeof vi.fn>
let onAirNow: Group

const flow = (side: Group, onAir: Group) => ({
  stromUrl: 'http://api.test/strom', flowId: `f-${side}`, state: 'playing', group: side === 'a' ? 'g1' : 'g1-prv', side, onAir, programUrl: null, strip: null,
  sources: [], cameras: [{ index: 0, label: 'Cam 1', flowId: 'cam-1' }], clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: side === onAir ? 3 : 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
})
const statusOn = (onAir: Group) => ({ running: true, ...flow(onAir, onAir), prv: flow(onAir === 'a' ? 'b' : 'a', onAir) }) as unknown as Status

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('open-replay.replay.view', 'both')
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  request = vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', request)
  installFakeSocket()
  views.current = {}
  rest = {}
  offline = false
  onAirNow = 'a'
  vi.spyOn(replayApi, 'playlistRun').mockImplementation(async (g) => {
    if (offline) throw new Error('offline')
    return rest[g] ?? { running: false }
  })
  vi.spyOn(replayApi, 'replayStatus').mockImplementation(async () => statusOn(onAirNow))
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function open(active: Screen = 'pgm', { connect = true }: { connect?: boolean } = {}) {
  function Host() {
    const [status, setStatus] = useState<Status>(() => statusOn(onAirNow))
    return <RunningReplay groupId="g1" title="G" status={status} fallback={null} onStatus={(s) => s.running && setStatus(s)} />
  }
  const { container } = render(<Host />)
  let seq = 0
  const snapshot = (over: Parameters<typeof sharedState>[0] = {}) => {
    const socket = FakeWebSocket.last()
    act(() => {
      socket.open()
      socket.receive({ type: 'snapshot', seq: ++seq, state: sharedState({ active, ...over }) })
    })
  }
  if (connect) snapshot()
  const change = (changes: { path: string; value: unknown }[]) => act(() => FakeWebSocket.last().receive({ type: 'change', seq: ++seq, changes }))
  /** The replay says the run on a screen changed, and the API answers for that screen's group. */
  const runs = (screen: Screen, r: replayApi.PlaylistRun) => {
    rest[screen === 'pgm' ? 'g1' : 'g1-prv'] = r
    change([{ path: `screens.${screen}.playlist`, value: r.running ? shared(r) : null }])
  }
  /** A Take from elsewhere: the groups change screens, and the run goes with its group. */
  const take = async (run: replayApi.PlaylistRun) => {
    onAirNow = 'b'
    rest = { 'g1-prv': run }
    change([
      { path: 'onAir', value: 'b' },
      { path: 'screens.pgm.side', value: 'b' },
      { path: 'screens.prv.side', value: 'a' },
      { path: 'screens.pgm.playlist', value: null },
      { path: 'screens.prv.playlist', value: shared(run) },
    ])
    await act(async () => {})
  }
  /** Every write of a set speed, as `[screen, speed]`, over the socket or over REST. */
  const written = () => [
    ...FakeWebSocket.all.flatMap((s) => s.sent).filter((m) => m.cmd === 'set_speed').map((m) => [m.screen, m.speed]),
    ...request.mock.calls.filter(([url]) => String(url).includes('set-speed')).map(([, init]) => Object.values(JSON.parse(String((init as RequestInit).body)) as object)),
  ]
  const row = (n: number) => [...container.querySelectorAll<HTMLElement>('.a-pl .crow')].find((r) => r.dataset.clip === `clip:${n}`)!
  const times = () => ['total', 'played', 'left'].map((k) => container.querySelector(`.a-pl .tfoot [data-k="${k}"]`)?.textContent)
  /** How many times the run has been read. */
  const reads = () => vi.mocked(replayApi.playlistRun).mock.calls.length
  return { snapshot, change, runs, take, written, row, times, reads }
}

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))

describe('a page that comes to a run already going only reads the speed (#307)', () => {
  it('opened during the run, after the dial was moved: no set_speed', async () => {
    rest.g1 = running()
    const page = open('prv', { connect: false })
    const state = { pgmRun: shared(running()) }
    page.snapshot(state)
    page.change([{ path: 'screens.pgm.setSpeed', value: 0.75 }])
    await settle()
    expect(page.reads()).toBeGreaterThan(0)
    expect(page.written()).toEqual([])
  })

  it('opened during the run with the run read before the socket opens: no set_speed', async () => {
    rest.g1 = running()
    const page = open('pgm', { connect: false })
    await settle()
    page.snapshot({ pgmRun: shared(running()) })
    await settle()
    expect(page.written()).toEqual([])
  })

  it('the next entry it sees start still moves the dial', async () => {
    rest.g1 = running()
    const page = open('pgm', { connect: false })
    page.snapshot({ pgmRun: shared(running()) })
    await settle()
    page.runs('pgm', running({ entryId: 'e2', index: 1 }))
    await waitFor(() => expect(page.written()).toEqual([['pgm', 0.25]]))
  })

  it('reconnected, with the run on a later entry: no set_speed', async () => {
    const page = open('pgm')
    await settle()
    page.runs('pgm', running())
    await waitFor(() => expect(page.written()).toEqual([['pgm', 0.5]]))
    act(() => FakeWebSocket.last().drop())
    await waitFor(() => expect(FakeWebSocket.all).toHaveLength(2), { timeout: 3000 })
    rest.g1 = running({ entryId: 'e2', index: 1 })
    page.snapshot({ pgmRun: shared(rest.g1) })
    await settle()
    expect(page.written()).toEqual([['pgm', 0.5]])
  })

  it('the network back and the run read before the socket is: no set_speed', async () => {
    const page = open('pgm')
    await settle()
    page.runs('pgm', running())
    await waitFor(() => expect(page.written()).toHaveLength(1))
    act(() => FakeWebSocket.last().drop())
    offline = true
    await act(async () => void (await new Promise((r) => setTimeout(r, 1200))))
    rest.g1 = running({ entryId: 'e2', index: 1 })
    offline = false
    await act(async () => void (await new Promise((r) => setTimeout(r, 1200))))
    expect(page.written()).toHaveLength(1)
  })
})

describe('the dial moves to each entry the page sees start (ADR-0015)', () => {
  it('the first one of a run started while the page is open, and the next', async () => {
    const page = open('pgm')
    await settle()
    page.runs('pgm', running())
    await waitFor(() => expect(page.written()).toEqual([['pgm', 0.5]]))
    page.runs('pgm', running({ entryId: 'e2', index: 1 }))
    await waitFor(() => expect(page.written()).toEqual([['pgm', 0.5], ['pgm', 0.25]]))
  })
})

describe('a run on the other screen leaves the clip on this one (#307)', () => {
  it('a clip on PGM and a run on PRV, PGM selected: outline, Total, Played, Left and Stop', async () => {
    const at = (s: number) => ({ t: String(1_800_000_000_000_000_000n + BigInt(s) * 1_000_000_000n), utc: '2027-01-15T08:00:00.000Z' })
    views.current['g1-a'] = makeView({ motion: { live: false, speed: 1, cursor: { at: at(103), frame: { utc: at(103).utc, frameInSecond: 0 } }, cue: { in: at(100), out: at(110), endAction: 'freeze' } } })
    const page = open('pgm')
    // PGM's clip player is on program (its input, after the one camera) and holds clip 1.
    page.change([{ path: 'screens.pgm.input', value: 3 }, { path: 'screens.pgm.clip', value: { id: 'clip:1', camera: 0 } }])
    await settle()
    page.runs('prv', running({ entryId: 'e2', index: 1 }))
    await settle()
    expect(page.row(1).className).toContain('on-pgm')
    expect(page.row(1).className).toContain('playing')
    expect(page.row(1).querySelector('.prog')).not.toBeNull()
    expect(page.row(1).querySelector('button[aria-label="Stop"]')!.getAttribute('title')).toBe('Stop (PGM)')
    expect(page.times()).toEqual(['00:10', '00:03', '00:07'])
  })
})

describe('the reset at the end of a run goes to the screen the run is on then (#307)', () => {
  it('a Take during the last entry, then the end: PRV is reset, PGM is not', async () => {
    const page = open('pgm')
    await settle()
    const last = running({ entryId: 'e2', index: 1 })
    page.runs('pgm', last)
    await waitFor(() => expect(page.written()).toEqual([['pgm', 0.25]]))
    await page.take(last)
    await settle()
    expect(page.written()).toEqual([['pgm', 0.25]])
    page.runs('prv', ended)
    await waitFor(() => expect(page.written()).toEqual([['pgm', 0.25], ['prv', 1]]))
  })
})
