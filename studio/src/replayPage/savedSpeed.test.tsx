// #89 (ADR-0015): a clip and a playlist entry play at their saved speed, the speed fader follows and goes back to 100 %, and Space plays an open clip at its own speed.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'

let stored: Clip[] = []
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
      playlists: [],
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
import { resetOverlays } from './overlays/overlayStore'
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
const mk = (n: number, a: number, b: number, speed?: number): Clip => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(a), outT: ns(b), at: 0, durationMs: (b - a) * 1000, tags: [], ...(speed !== undefined ? { speed } : {}) })

/** A clip player's view: rolling at `speed`, its cue on [a, b] s, the cursor at `at` s. */
function playerView(speed: number, at: number, a = 100, b = 110): ReplayView {
  const v = makeView({ motion: { live: false, speed, cursor: { at: inst(at), frame: { utc: utc(at), frameInSecond: 0 } }, cue: { in: inst(a), out: inst(b), endAction: 'freeze' } } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}

function liveClient(v: ReplayView) {
  let cur = v
  const subs = new Set<() => void>()
  const f = fakeReplayClient(v)
  const client = { subscribe: (l: () => void) => (subs.add(l), () => void subs.delete(l)), getView: () => cur, send: f.send } as unknown as typeof f.client
  return { client, send: f.send, set: (n: ReplayView) => act(() => { cur = n; subs.forEach((l) => l()) }) }
}

type Item = { clipId: string; speed?: number }
let plNow: number | null = null
let cue: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  stored = [mk(1, 100, 110, 0.5), mk(2, 200, 210), mk(3, 300, 310, 0.25)]
  plNow = null
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(replayApi, 'playlistRun').mockResolvedValue({ running: false })
  cue = vi.spyOn(replayApi, 'cueClip').mockResolvedValue({ player: 'a', clipId: 'clip:1', streamId: 'cam-1', playing: true })
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setup(o: { pgmView: ReplayView; items?: Item[] }) {
  localStorage.setItem('open-replay.replay.view', 'pgm')
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  const cam = fakeReplayClient(makeView())
  const a = liveClient(o.pgmView)
  const b = liveClient(makeView())
  const Host = () => {
    const clipping = useClipping('g1', cam.client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    const playlist = o.items ? ({ open: { id: 'pl1', items: o.items }, playing: plNow !== null ? { id: 'pl1', items: o.items } : null, runNow: plNow, isPlaying: () => plNow !== null, now: plNow, playlists: [] } as unknown as PlaylistCtl) : null
    return (
      <ReplayPage
        title="G"
        client={cam.client}
        clientB={b.client}
        programClient={a.client}
        angle="Camera 1"
        clipping={clipping}
        quick={{ groupId: 'g1', streamId: () => 'cam-1', cameraName: (id) => id, card, clipping }}
        side={{ groupId: 'g1', card, cameraName: (id) => id }}
        output={playlist ? { playlist, tab: 'clips' } : undefined}
        pgmPlayerId="a"
      />
    )
  }
  const out = render(<Host />)
  const row = (name: string) => screen.getByText(name, { selector: '.crow .n' }).closest('.crow') as HTMLElement
  const btn = (name: string, label: string) => row(name).querySelector<HTMLElement>(`button[aria-label="${label}"]`)!
  /** The tick the fader's cap is on, in percent. */
  const cap = () => out.container.querySelector<HTMLElement>('#ticks .tk.on')?.dataset['d'] ?? null
  const go = async (n: number | null) => {
    plNow = n
    await act(async () => out.rerender(<Host />))
  }
  return { a, row, btn, cap, go }
}

describe('Play at the saved speed (#89)', () => {
  it('a 50 % clip plays at 50 % whatever the fader shows, and the fader moves to 50', async () => {
    const m = setup({ pgmView: playerView(0, 100) })
    expect(m.cap()).toBe('100')
    await act(async () => void fireEvent.click(m.btn('Clip 1', 'Play')))
    expect(cue).toHaveBeenCalledWith('g1', 'clip:1', expect.objectContaining({ play: true, speed: 0.5 }))
    expect(m.cap()).toBe('50')
  })

  it('a clip at 100 % plays at 100 % and the fader shows 100', async () => {
    const m = setup({ pgmView: playerView(0, 200, 200, 210) })
    await act(async () => void fireEvent.click(m.btn('Clip 1', 'Play')))
    expect(m.cap()).toBe('50')
    await act(async () => void fireEvent.click(m.btn('Clip 2', 'Play')))
    expect(cue).toHaveBeenLastCalledWith('g1', 'clip:2', expect.objectContaining({ speed: 1 }))
    expect(m.cap()).toBe('100')
  })

  it('Stop puts the fader back to 100 %', async () => {
    const m = setup({ pgmView: playerView(0, 100) })
    await act(async () => void fireEvent.click(m.btn('Clip 1', 'Play')))
    expect(m.cap()).toBe('50')
    await m.a.set(playerView(0.5, 102)) // Strom reports it rolling
    await act(async () => void fireEvent.click(m.btn('Clip 1', 'Stop')))
    expect(m.a.send).toHaveBeenCalledWith({ cmd: 'pause' })
    expect(m.cap()).toBe('100')
  })

  it('the clip reaching its end puts the fader back to 100 %', async () => {
    const m = setup({ pgmView: playerView(0, 100) })
    await act(async () => void fireEvent.click(m.btn('Clip 1', 'Play')))
    expect(m.cap()).toBe('50')
    await m.a.set(playerView(0.5, 102))
    expect(m.cap()).toBe('50')
    await m.a.set(playerView(0.5, 111))
    expect(m.cap()).toBe('100')
  })
})

describe('Space on an open clip (#89, ADR-0015)', () => {
  const space = () => act(() => void fireEvent.keyDown(document.body, { key: ' ' }))

  it('a clip with a saved speed other than 1 plays at that speed', async () => {
    const m = setup({ pgmView: playerView(0, 100) })
    space()
    expect(m.a.send).toHaveBeenCalledWith({ cmd: 'play', speed: 0.5 })
    expect(m.cap()).toBe('50')
  })

  it('a clip at 100 % plays at 1x', async () => {
    const m = setup({ pgmView: playerView(0, 200, 200, 210) })
    space()
    expect(m.a.send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
  })
})

describe('a playlist run (#89)', () => {
  // clip 1 saved at 50 %, clip 2 at 100 %; the second entry has its own 25 %, the third follows clip 1.
  const items: Item[] = [{ clipId: 'clip:1' }, { clipId: 'clip:2', speed: 0.25 }, { clipId: 'clip:1' }, { clipId: 'clip:3', speed: 1 }]

  it('the fader moves to each entry\'s speed (its own, else its clip\'s), a change during one entry never carries on, and it ends at 100 %', async () => {
    const m = setup({ pgmView: playerView(1, 100), items })
    expect(m.cap()).toBe('100')
    await m.go(0)
    expect(m.cap()).toBe('50') // follows clip 1
    act(() => void fireEvent.keyDown(document.body, { key: 'l' })) // a shuttle during the entry: for now only
    expect(m.cap()).toBe('200')
    await m.go(1)
    expect(m.cap()).toBe('25') // the entry's own speed
    await m.go(2)
    expect(m.cap()).toBe('50') // back at its clip's speed
    await m.go(3)
    expect(m.cap()).toBe('100') // its own 100 % although its clip is at 25 %
    await m.go(null) // finished or stopped
    expect(m.cap()).toBe('100')
  })

  it('Stop of the run puts the fader back to 100 %', async () => {
    const m = setup({ pgmView: playerView(1, 100), items })
    await m.go(0)
    expect(m.cap()).toBe('50')
    await m.go(null)
    expect(m.cap()).toBe('100')
  })
})
