// #106: the Output panel's Cued and Playing clip, as the page wires them: Playing clip is PGM's only, Cued is PGM's cue, else PRV's, else the
// next playlist entry, and after a Take both follow the roles. The page is rendered whole; a fake client per player, whose view the test changes
// the way Strom's state would.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'

let stored: Clip[] = []
let lists: unknown[] = []
const listeners = new Set<() => void>()
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { renameClip: vi.fn(), deleteClip: vi.fn(), updateClip: vi.fn(), saveClip: vi.fn(), settled: vi.fn(async () => {}), openPlaylist: vi.fn(), createPlaylist: vi.fn() },
    loadLibrary: vi.fn(),
    useData: () => ({
      clips: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
      marks: [],
      playlists: lists,
      tally: false,
      library: { status: 'loading' },
      settings: { markTags: [] },
    }),
  }
})
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))

import * as replayApi from '../lib/replayApi'
import { ReplayPage } from './ReplayPage'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import type { ReplayView } from '../lib/replayV3/types'
import type { PlaylistCtl } from './usePlaylistCtl'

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

function viewOf(speed: number, at: number, cue = false): ReplayView {
  const v = makeView({ motion: { live: false, speed, cursor: { at: inst(at), frame: { utc: utc(at), frameInSecond: 0 } }, ...(cue ? { cue: { in: inst(at), out: inst(at + 5), endAction: 'freeze' } } : {}) } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}



let cue: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  stored = [mk(1, 100, 105), mk(2, 200, 203)]
  lists = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  cue = vi.spyOn(replayApi, 'cueClip').mockResolvedValue({ player: 'a', clipId: 'clip:1', streamId: 'cam-1', playing: false })
  vi.spyOn(replayApi, 'playlistRun').mockResolvedValue({ running: false })
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A fake client whose view can change: `set` swaps it and tells the page. */
function liveClient(v: ReplayView) {
  let cur = v
  const subs = new Set<() => void>()
  const f = fakeReplayClient(v)
  const client = { subscribe: (l: () => void) => (subs.add(l), () => void subs.delete(l)), getView: () => cur, send: f.send } as unknown as typeof f.client
  return { client, send: f.send, set: (n: ReplayView) => act(() => { cur = n; subs.forEach((l) => l()) }) }
}

const live = () => viewOf(1, 1800)
/** PGM's clip player playing clip 1 (cue at its In, rolling). */
const rolling = (n: 1 | 2, at: number): ReplayView => {
  const [a, b] = n === 1 ? [100, 105] : [200, 203]
  const v = makeView({ motion: { live: false, speed: 1, cursor: { at: inst(at), frame: { utc: utc(at), frameInSecond: 0 } }, cue: { in: inst(a), out: inst(b), endAction: 'freeze' } } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}
const playingClip1 = () => rolling(1, 101)
const items = [{ clipId: 'clip:1', speed: 1, audio: true }, { clipId: 'clip:2', speed: 1, audio: true }]
const playlist = (now: number | null) => {
  const pl = { id: 'p1', name: 'List', groupId: 'g1', autoPlay: true, endAction: 'freeze', items }
  return { open: pl, playing: now !== null ? pl : null, runNow: now, isPlaying: () => now !== null, now } as unknown as PlaylistCtl
}

type Mode = 'both' | 'pgm' | 'prv'
interface Opts {
  mode?: Mode
  /** The clip player on PGM (a fake with a view that changes), else the camera client is PGM. */
  pgmPlayer?: ReturnType<typeof liveClient>
  prvPlayer?: ReturnType<typeof liveClient>
  swapped?: boolean
  onAir?: 'a' | 'b'
  now?: number | null
}

function setup(o: Opts = {}) {
  localStorage.setItem('open-replay.replay.view', o.mode ?? 'both')
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  const cam = fakeReplayClient(live())
  const a = o.pgmPlayer ?? liveClient(live())
  const b = o.prvPlayer ?? liveClient(viewOf(0, 100, true))
  const Host = ({ onAir, now, swapped }: { onAir: 'a' | 'b'; now: number | null; swapped: boolean }) => {
    const clipping = useClipping('g1', cam.client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <ReplayPage
        title="G"
        client={cam.client}
        clientB={b.client}
        programClient={swapped ? b.client : a.client}
        prvClient={swapped ? a.client : undefined}
        angle="Camera 1"
        clipping={clipping}
        quick={{ groupId: 'g1', streamId: () => 'cam-1', cameraName: (id) => id, card, clipping }}
        side={{ groupId: 'g1', card, cameraName: (id) => id }}
        prv={{ groupId: 'g1', flowGroupId: 'g1-prv', streamId: () => 'cam-3', angle: 'Camera 3' }}
        output={{ playlist: playlist(now), tab: 'clips' }}
        prvPlayerId="a"
        pgmPlayerId="a"
        take={{ run: () => {}, busy: false, onAir }}
      />
    )
  }
  const state = { onAir: o.onAir ?? 'a', now: o.now ?? null, swapped: o.swapped ?? false }
  const out = render(<Host {...state} />)
  const again = async (over: Partial<typeof state>) => {
    Object.assign(state, over)
    out.rerender(<Host {...state} />)
    await act(async () => {})
  }
  const vid = (id: 'vid' | 'vid2') => out.container.querySelector<HTMLElement>(`#${id}`)!
  const row = (name: string) => screen.getByText(name, { selector: '.crow .n' }).closest('.crow') as HTMLElement
  const cued = () => ({ text: out.container.querySelector('#uQ')!.textContent, amber: out.container.querySelector('#uQ')!.classList.contains('cued') })
  const playing = () => out.container.querySelector('#uP')!.textContent
  return { a, b, vid, row, cued, playing, again, out }
}
const settle = () => act(async () => {})
const DASH = '–'
const play = (m: ReturnType<typeof setup>, name: string) => fireEvent.click(m.row(name).querySelector('[data-a="play"]')!)

describe('Cued and Playing clip follow the roles (#106)', () => {
  it('Both: a clip cued on PRV shows amber under Cued, and Playing clip stays a dash', async () => {
    const m = setup()
    expect(m.cued()).toEqual({ text: DASH, amber: false })
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    expect(m.cued()).toEqual({ text: 'Clip 1', amber: true })
    expect(m.playing()).toBe(DASH)
  })

  it('Both: a clip played on PRV is not on air, so Playing clip stays a dash (and Cued has no cue to show)', async () => {
    const m = setup({ prvPlayer: liveClient(viewOf(0, 100, true)) })
    fireEvent.pointerDown(m.vid('vid2'))
    play(m, 'Clip 1')
    await settle()
    expect(cue).toHaveBeenCalledWith('g1-prv', 'clip:1', expect.objectContaining({ play: true }))
    m.b.set(rolling(1, 101)) // Strom: PRV's player rolls
    expect(m.playing()).toBe(DASH)
    expect(m.cued()).toEqual({ text: DASH, amber: false })
  })

  it('Both: PGM playing a clip shows its name under Playing clip, and PRV\'s cue under Cued in amber', async () => {
    const m = setup({ pgmPlayer: liveClient(playingClip1()), prvPlayer: liveClient(viewOf(0, 200, true)) })
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    expect(m.playing()).toBe('Clip 1')
    expect(m.cued().amber).toBe(true)
  })

  it('a Take swaps the cells with the roles: the clip cued on PRV is PGM\'s cue, and the one that played on air is PRV\'s now', async () => {
    const m = setup({ pgmPlayer: liveClient(playingClip1()), prvPlayer: liveClient(viewOf(0, 200, true)) })
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    expect(m.playing()).toBe('Clip 1')
    expect(m.cued()).toEqual({ text: 'Clip 2', amber: true })
    // The Take: the other group is on air; the page is handed the players the other way round.
    await m.again({ onAir: 'b', swapped: true })
    expect(m.cued()).toEqual({ text: 'Clip 2', amber: true })
    expect(m.playing()).toBe(DASH) // clip 1 is on PRV now; clip 2 is only cued on PGM
    m.b.set(rolling(2, 201)) // clip 2 rolls on PGM
    expect(m.playing()).toBe('Clip 2')
    expect(m.cued()).toEqual({ text: DASH, amber: false })
  })

  for (const mode of ['pgm', 'prv'] as const) {
    it(`${mode.toUpperCase()}-only view: Play puts the clip on PGM and its name shows under Playing clip, and back to live clears it`, async () => {
      const a = liveClient(live())
      const m = setup({ mode, pgmPlayer: a })
      expect(m.playing()).toBe(DASH)
      play(m, 'Clip 1')
      await settle()
      expect(cue).toHaveBeenCalledWith('g1', 'clip:1', expect.objectContaining({ play: true }))
      a.set(playingClip1())
      expect(m.playing()).toBe('Clip 1')
      expect(m.cued()).toEqual({ text: DASH, amber: false })
      a.set(live())
      expect(m.playing()).toBe(DASH)
    })
  }

  it('PGM only: a clip cued on PGM shows amber under Cued, then moves to Playing clip when it plays', async () => {
    const a = liveClient(live())
    const m = setup({ mode: 'pgm', pgmPlayer: a })
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(screen.getByRole('button', { name: /Cue/ }))
    await settle()
    a.set(viewOf(0, 100, true))
    expect(m.cued()).toEqual({ text: 'Clip 1', amber: true })
    expect(m.playing()).toBe(DASH)
    a.set(playingClip1())
    expect(m.playing()).toBe('Clip 1')
    expect(m.cued()).toEqual({ text: DASH, amber: false })
  })

  it('a playlist started with PRV selected is not on air: Playing clip stays a dash, Cued shows the next entry', async () => {
    const m = setup()
    expect(m.vid('vid2').classList.contains('act')).toBe(true) // the page opens on PRV
    await m.again({ now: 0 })
    expect(m.playing()).toBe(DASH)
    expect(m.cued()).toEqual({ text: 'Clip 2', amber: false })
  })

  it('a playlist started with PGM selected: Playing clip follows the entry, Cued shows the next one', async () => {
    const m = setup()
    fireEvent.pointerDown(m.vid('vid'))
    await m.again({ now: 0 })
    expect(m.playing()).toBe('Clip 1')
    expect(m.cued()).toEqual({ text: 'Clip 2', amber: false })
    await m.again({ now: 1 })
    expect(m.playing()).toBe('Clip 2')
  })

  it('a Take mid-run moves the run with its group: on PGM it goes off air, on PRV it comes on air', async () => {
    const m = setup()
    fireEvent.pointerDown(m.vid('vid'))
    await m.again({ now: 0 })
    expect(m.playing()).toBe('Clip 1')
    await m.again({ onAir: 'b' })
    expect(m.playing()).toBe(DASH)
    await m.again({ onAir: 'a' })
    expect(m.playing()).toBe('Clip 1')
  })

  it('a run that started on PRV comes on air with a Take', async () => {
    const m = setup()
    await m.again({ now: 0 })
    expect(m.playing()).toBe(DASH)
    await m.again({ onAir: 'b' })
    expect(m.playing()).toBe('Clip 1')
  })
})
