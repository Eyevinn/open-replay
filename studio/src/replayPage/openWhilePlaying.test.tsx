// #213: another playlist is open while one plays. The page follows the playlist the run is on, not the one open in the tab.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'
import type { PlaylistCtl } from './usePlaylistCtl'

let stored: Clip[] = []
const setClipCamera = vi.fn()
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { renameClip: vi.fn(), deleteClip: vi.fn(), updateClip: vi.fn(), saveClip: vi.fn(), settled: vi.fn(async () => {}), openPlaylist: vi.fn(), createPlaylist: vi.fn(), setItemCamera: vi.fn(), setClipCamera: (...a: unknown[]) => setClipCamera(...a) },
    loadLibrary: vi.fn(),
    useData: () => ({
      clips: useSyncExternalStore(
        () => () => {},
        () => stored,
      ),
      marks: [],
      playlists: [],
      tally: false,
      library: { status: 'loading' },
      settings: { markTags: [] },
    }),
  }
})
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
vi.mock('./overlays', async (orig) => ({ ...(await orig<typeof import('./overlays')>()), toast: vi.fn() }))

import * as replayApi from '../lib/replayApi'
import { ReplayPage } from './ReplayPage'
import { clipEndSeen } from './clipEndStore'
import { toast } from './overlays'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'
import { stripFor } from './testStrip'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import type { ReplayView } from '../lib/replayV3/types'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(s) * SEC).toString()
const utc = (s: number) => new Date(Date.parse('2026-01-01T12:00:00.000Z') + s * 1000).toISOString()
const inst = (s: number) => ({ t: ns(s), utc: utc(s) })
const mk = (n: number, a: number, b: number): Clip => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(a), outT: ns(b), at: 0, durationMs: (b - a) * 1000, tags: [] })
const withRange = (v: ReplayView): ReplayView => ({ ...v, range: { start: inst(0), liveEdge: inst(3601), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } })

/** A player on clip 1 (In 100 s, Out 110 s), rolling at `speed`, not live. */
const playing = (speed = 1, at = 102): ReplayView => withRange(makeView({ motion: { live: false, speed, cursor: { at: inst(at), frame: { utc: utc(at), frameInSecond: 0 } }, cue: { in: inst(100), out: inst(110), endAction: 'live' } } }))
/** A player that is live and holds no cue: the clip went back to live (what the mocks do at the end action `live`). */
const live = (): ReplayView => withRange(makeView({ motion: { live: true, speed: 1 } }))

function liveClient(v: ReplayView) {
  let cur = v
  const subs = new Set<() => void>()
  const f = fakeReplayClient(v)
  const client = { subscribe: (l: () => void) => (subs.add(l), () => void subs.delete(l)), getView: () => cur, send: f.send } as unknown as typeof f.client
  return { client, send: f.send, set: (n: ReplayView) => act(() => { cur = n; subs.forEach((l) => l()) }) }
}

const items = [{ clipId: 'clip:1', speed: 0.5, audio: true, entryId: 'e1' }, { clipId: 'clip:1', speed: 1, audio: true, entryId: 'e2' }]
const A = { id: 'pa', name: 'List A', groupId: 'g1', items, autoPlay: false, endAction: 'freeze' }
const B = { id: 'pb', name: 'List B', groupId: 'g1', items: [], autoPlay: false, endAction: 'freeze' }
/** A plays, B is the open playlist: `now` (the open one's) is null, `runNow` is A's entry. */
const ctl = (runNow: number | null, stop: () => Promise<void>, runScreen?: 'pgm' | 'prv') =>
  ({ runScreen, playlists: [A, B], open: B, playing: A, runNow, now: null, isPlaying: (p: { id: string }) => p.id === 'pa', stop, next: null, menus: {}, hooks: {} }) as unknown as PlaylistCtl

const sources = [
  { index: 0, label: 'Camera 1' },
  { index: 1, label: 'Camera 2' },
  { index: 2, label: 'Camera 3' },
]
const ids = ['cam-1', 'cam-2', 'cam-3']
let cut: ReturnType<typeof vi.spyOn>
let cue: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  clipEndSeen('live')
  stored = [mk(1, 100, 110)]
  setClipCamera.mockClear()
  vi.mocked(toast).mockClear()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  cut = vi.spyOn(replayApi, 'cutToProgram').mockImplementation(async (_g, i) => ({ program: i }))
  cue = vi.spyOn(replayApi, 'cueClip').mockResolvedValue({ player: 'a', clipId: 'clip:1', streamId: 'cam-1', playing: true })
  vi.spyOn(replayApi, 'playlistRun').mockResolvedValue({ running: false })
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setup(o: { mode: 'both' | 'pgm' | 'prv'; pgmView?: ReplayView; prvView?: ReplayView; runNow?: number | null; runScreen?: 'pgm' | 'prv' }) {
  const stop = vi.fn(async () => {})
  localStorage.setItem('open-replay.replay.view', o.mode)
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  const cam = fakeReplayClient(withRange(makeView({ motion: { live: true, speed: 1 } })))
  const a = liveClient(o.pgmView ?? live())
  const b = liveClient(o.prvView ?? live())
  const Host = () => {
    const clipping = useClipping('g1', cam.client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <ReplayPage
        title="G"
        client={cam.client}
        clientB={b.client}
        prvClient={b.client}
        programClient={a.client}
        angle="Camera 1"
        clipping={clipping}
        quick={{ groupId: 'g1', streamId: () => 'cam-1', cameraName: (id) => id, card, clipping }}
        side={{ groupId: 'g1', card, cameraName: (id) => id }}
        prv={{ groupId: 'g1', flowGroupId: 'g1-prv', streamId: () => 'cam-3', angle: 'Camera 3' }}
        angles={{ groupId: 'g1', sources, strip: stripFor(sources), program: 0, streamIdOf: (i) => ids[i] ?? null, indexOfStream: (s) => (ids.indexOf(s) < 0 ? null : ids.indexOf(s)) }}
        prvAngles={{ groupId: 'g1-prv', sources, strip: stripFor(sources), program: 2, streamIdOf: (i) => ids[i] ?? null, indexOfStream: (s) => (ids.indexOf(s) < 0 ? null : ids.indexOf(s)) }}
        output={{ playlist: ctl(o.runNow ?? 0, stop, o.runScreen), tab: 'playlist' }}
        prvPlayerId="a"
        pgmPlayerId="a"
      />
    )
  }
  const out = render(<Host />)
  const row = () => screen.getByText('Clip 1', { selector: '.crow .n' }).closest('.crow') as HTMLElement
  const btn = (label: string) => row().querySelector<HTMLElement>(`button[aria-label="${label}"]`)
  const tile = (i: number) => screen.getAllByTestId(`angle-${i}`).find((t) => t.closest<HTMLElement>('#angles')?.style.display !== 'none')!
  return { a, b, row, btn, tile, out, stop }
}


describe('a camera click while A plays and B is open (ADR-0021)', () => {
  it('on PGM it stops the run and sends PGM live', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(m.stop).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(m.a.send).toHaveBeenCalledWith({ cmd: 'live' }))
  })
  it('on PRV it stops the run and sends PRV live', async () => {
    const m = setup({ mode: 'prv' })
    await act(async () => {})
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(m.stop).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(m.b.send.mock.calls.map((c) => c[0])).toContainEqual({ cmd: 'live' }))
  })
})

describe('a run shown from the screen that is not selected (#302)', () => {
  it('a camera click on PRV leaves the run on PGM going', async () => {
    localStorage.setItem('open-replay.replay.view', 'both') // PRV is the selected screen
    const m = setup({ mode: 'both', runScreen: 'pgm' })
    await act(async () => {})
    fireEvent.click(m.tile(1))
    await act(async () => {})
    expect(m.stop).not.toHaveBeenCalled()
  })
})

describe('the speed fader while A plays and B is open', () => {
  const cap = (out: HTMLElement) => out.querySelector<HTMLElement>('#ticks .tk.on')?.dataset['d'] ?? null
  it('stays at the speed of the playing entry of A (it is not reset because another playlist is open)', async () => {
    const m = setup({ mode: 'pgm', runNow: 0 })
    await act(async () => {})
    expect(cap(m.out.container)).toBe('50') // A's entry is at 50 %, B is the one open
  })
})
