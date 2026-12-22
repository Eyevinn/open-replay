// #66: a clip that has gone back to live is no longer the clip a camera click saves onto, on PGM and on PRV.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'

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

function setup(o: { mode: 'both' | 'pgm'; pgmView?: ReplayView; prvView?: ReplayView }) {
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
        programClient={a.client}
        angle="Camera 1"
        clipping={clipping}
        quick={{ groupId: 'g1', streamId: () => 'cam-1', cameraName: (id) => id, card, clipping }}
        side={{ groupId: 'g1', card, cameraName: (id) => id }}
        prv={{ groupId: 'g1', flowGroupId: 'g1-prv', streamId: () => 'cam-3', angle: 'Camera 3' }}
        angles={{ groupId: 'g1', sources, strip: stripFor(sources), program: 0, streamIdOf: (i) => ids[i] ?? null, indexOfStream: (s) => (ids.indexOf(s) < 0 ? null : ids.indexOf(s)) }}
        prvAngles={{ groupId: 'g1-prv', sources, strip: stripFor(sources), program: 2, streamIdOf: (i) => ids[i] ?? null, indexOfStream: (s) => (ids.indexOf(s) < 0 ? null : ids.indexOf(s)) }}
        prvPlayerId="a"
        pgmPlayerId="a"
      />
    )
  }
  const out = render(<Host />)
  const row = () => screen.getByText('Clip 1', { selector: '.crow .n' }).closest('.crow') as HTMLElement
  const btn = (label: string) => row().querySelector<HTMLElement>(`button[aria-label="${label}"]`)
  const tile = (i: number) => screen.getAllByTestId(`angle-${i}`).find((t) => t.closest<HTMLElement>('#angles')?.style.display !== 'none')!
  return { a, b, row, btn, tile, out }
}

const nextCue = () => vi.mocked(toast).mock.calls.filter((c) => String(c[0]).includes('from the next cue'))

describe('PGM: a clip that has gone back to live (#66)', () => {
  it('while the clip plays, a camera click saves the camera onto the clip and leaves the picture alone', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    await act(async () => void fireEvent.click(m.btn('Play')!))
    await m.a.set(playing())
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(setClipCamera).toHaveBeenCalledWith('clip:1', 'cam-2'))
    expect(cut).not.toHaveBeenCalled()
    expect(nextCue()).toHaveLength(1)
  })

  it('holding its last frame (freeze, nothing live) is the same', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    await act(async () => void fireEvent.click(m.btn('Play')!))
    await m.a.set(playing(0, 110))
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(setClipCamera).toHaveBeenCalledTimes(1))
    expect(cut).not.toHaveBeenCalled()
  })

  it('after the clip ends back at live, a camera click cuts PGM, with no toast and the clip\'s camera unchanged', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    await act(async () => void fireEvent.click(m.btn('Play')!))
    await m.a.set(playing())
    await m.a.set(live()) // end action live
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(cut).toHaveBeenCalledWith('g1', 1))
    expect(setClipCamera).not.toHaveBeenCalled()
    expect(nextCue()).toHaveLength(0)
  })

  it('the transport\'s Back to live on a clip ends it the same way', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    await act(async () => void fireEvent.click(m.btn('Play')!))
    await m.a.set(playing(0, 104)) // held
    await m.a.set(live())
    fireEvent.click(m.tile(2))
    await waitFor(() => expect(cut).toHaveBeenCalledWith('g1', 2))
    expect(setClipCamera).not.toHaveBeenCalled()
  })

  it('a looping clip stays live-false and keeps saving onto the clip', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    await act(async () => void fireEvent.click(m.btn('Play')!))
    await m.a.set(playing(1, 102))
    await m.a.set(playing(1, 100)) // wrapped round
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(setClipCamera).toHaveBeenCalledTimes(1))
    expect(cut).not.toHaveBeenCalled()
  })

  it('stale live: Play while the player still reports live from before does not end the clip at once', async () => {
    const m = setup({ mode: 'pgm', pgmView: live() })
    await act(async () => {})
    await act(async () => void fireEvent.click(m.btn('Play')!))
    expect(cue).toHaveBeenCalled()
    // the player has not reported the new cue yet: still live
    await m.a.set(live())
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(setClipCamera).toHaveBeenCalledWith('clip:1', 'cam-2'))
    expect(cut).not.toHaveBeenCalled()
    // then it plays, and only the later return to live ends the clip
    await m.a.set(playing())
    await m.a.set(live())
    fireEvent.click(m.tile(2))
    await waitFor(() => expect(cut).toHaveBeenCalledWith('g1', 2))
  })

  it('Play again after the clip went live saves onto the clip again, not a cut', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    await act(async () => void fireEvent.click(m.btn('Play')!))
    await m.a.set(playing())
    await m.a.set(live())
    await act(async () => void fireEvent.click(m.btn('Play')!))
    await m.a.set(playing())
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(setClipCamera).toHaveBeenCalledTimes(1))
    expect(cut).not.toHaveBeenCalled()
  })

  it('the red outline, the time bar and Stop end when the clip has gone back to live', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    await act(async () => void fireEvent.click(m.btn('Play')!))
    await m.a.set(playing())
    expect(m.row().className).toContain('playing')
    expect(m.btn('Stop')).not.toBeNull()
    expect(m.out.container.querySelector('.a-pl .tfoot [data-k="left"]')!.classList.contains('on')).toBe(true)
    await m.a.set(live())
    expect(m.row().className).not.toContain('playing')
    expect(m.btn('Stop')).toBeNull()
    expect(m.btn('Play')).not.toBeNull()
    expect(m.out.container.querySelector('.a-pl .tfoot [data-k="left"]')!.classList.contains('on')).toBe(false)
  })
})

describe('PRV: a clip that has gone back to live (#66)', () => {
  it('while the clip is on PRV a click cues it again from that camera; once PRV\'s player is live it is a plain PRV camera click', async () => {
    const m = setup({ mode: 'both' })
    await act(async () => {})
    await act(async () => void fireEvent.doubleClick(m.row()))
    await m.b.set(playing())
    cue.mockClear()
    fireEvent.click(m.tile(1))
    await waitFor(() => expect(cue).toHaveBeenCalledWith('g1-prv', 'clip:1', expect.objectContaining({ streamId: 'cam-2', keepPosition: true })))
    expect(cut).not.toHaveBeenCalled()
    cue.mockClear()
    await m.b.set(live())
    fireEvent.click(m.tile(0))
    await waitFor(() => expect(cut).toHaveBeenCalledWith('g1-prv', 0))
    expect(cue).not.toHaveBeenCalled()
    expect(setClipCamera).not.toHaveBeenCalled()
  })

  it('stale live on PRV: loading a clip while the player still reports live does not end it at once', async () => {
    const m = setup({ mode: 'both' })
    await act(async () => {})
    await act(async () => void fireEvent.doubleClick(m.row()))
    cue.mockClear()
    fireEvent.click(m.tile(1)) // the player still says live from before
    await waitFor(() => expect(cue).toHaveBeenCalledTimes(1))
    expect(cut).not.toHaveBeenCalled()
  })
})
