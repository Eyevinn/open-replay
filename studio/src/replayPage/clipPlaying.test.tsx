// #60: a playing clip's red outline and the Clips tab's Total / Played / Left bar.
// (the mocks below are shared with prvClips.test.tsx)
// #42 (original note): where a clip goes. A double-click loads it in PRV (PRV's own clip player), the Play button plays it on PGM, and a clip on
// PRV never touches clip player A (the playlists). A fake client per screen: each test says which client got which command.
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


/** A player's view: rolling at `speed`, its cue on clip `n` (In at `a` s, Out at `b` s), the cursor at `at` s. */
function playerView(speed: number, at: number, a = 100, b = 105): ReplayView {
  const v = makeView({ motion: { live: false, speed, cursor: { at: inst(at), frame: { utc: utc(at), frameInSecond: 0 } }, cue: { in: inst(a), out: inst(b), endAction: 'freeze' } } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}

beforeEach(() => {
  localStorage.clear()
  stored = [mk(1, 100, 110), mk(2, 200, 203)]
  lists = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(replayApi, 'playlistRun').mockResolvedValue({ running: false })
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** `pgmView` is on PGM's clip player (program on a clip player); `prvView` on PRV's (loaded, as after a refresh). */
function setup(o: { mode?: 'both' | 'prv' | 'pgm'; pgmView?: ReplayView; prvView?: ReplayView } = {}) {
  localStorage.setItem('open-replay.replay.view', o.mode ?? 'both')
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  const cam = fakeReplayClient(viewOf(1, 1800))
  const a = o.pgmView ? fakeReplayClient(o.pgmView) : null
  const b = fakeReplayClient(o.prvView ?? viewOf(0, 100, true))
  const Host = () => {
    const clipping = useClipping('g1', cam.client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <ReplayPage
        title="G"
        client={cam.client}
        clientB={b.client}
        programClient={a?.client}
        prvClip={o.prvView !== undefined}
        angle="Camera 1"
        clipping={clipping}
        quick={{ groupId: 'g1', streamId: () => 'cam-1', cameraName: (id) => id, card, clipping }}
        side={{ groupId: 'g1', card, cameraName: (id) => id }}
        prv={{ groupId: 'g1', flowGroupId: 'g1-prv', streamId: () => 'cam-3', angle: 'Camera 3' }}
        prvPlayerId="a"
        pgmPlayerId="a"
      />
    )
  }
  const out = render(<Host />)
  const row = (name: string) => screen.getByText(name, { selector: '.crow .n' }).closest('.crow') as HTMLElement
  const bar = () => Array.from(out.container.querySelectorAll('.a-pl .times b')).map((e) => e.textContent)
  return { row, bar, out }
}

describe('a playing clip (#60)', () => {
  it('after a refresh with PRV rolling clip 1 at 50 %: red outline on it only, Total counts the speed', async () => {
    const m = setup({ prvView: playerView(0.5, 102) })
    await act(async () => {})
    expect(m.row('Clip 1').className).toContain('playing')
    expect(m.row('Clip 2').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:20', '00:04', '00:16']) // 10 s at 50 %, 2 s in = 4 s played
  })

  it('a clip that is both selected and playing keeps both classes; the selected one that is not playing has only sel', async () => {
    const m = setup({ prvView: playerView(1, 101) })
    await act(async () => {})
    fireEvent.click(m.row('Clip 1'))
    expect(m.row('Clip 1').className).toMatch(/sel.*playing|playing.*sel/)
    fireEvent.click(m.row('Clip 2'))
    expect(m.row('Clip 1').className).toContain('playing')
    expect(m.row('Clip 1').className).not.toContain('sel')
    expect(m.row('Clip 2').className).not.toContain('playing')
  })

  it('paused: no outline, the bar keeps the position', async () => {
    const m = setup({ prvView: playerView(0, 103) })
    await act(async () => {})
    expect(m.row('Clip 1').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:10', '00:03', '00:07'])
  })

  it('at the end, holding: no outline, Played equals Total and Left is 00:00', async () => {
    const m = setup({ prvView: playerView(0, 112) })
    await act(async () => {})
    expect(m.row('Clip 1').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:10', '00:10', '00:00'])
  })

  it('PGM alone on view: the clip on PGM\'s player shows its outline and times', async () => {
    const m = setup({ mode: 'pgm', pgmView: playerView(1, 202, 200, 203) })
    await act(async () => {})
    expect(m.row('Clip 2').className).toContain('playing') // PGM's own player
  })

  it('nothing on a player: the selected (newest) clip\'s length, Played 00:00', async () => {
    const m = setup({ prvView: undefined })
    await act(async () => {})
    expect(m.row('Clip 2').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:03', '00:00', '00:03'])
  })

  it('no clips at all: 00:00 throughout', async () => {
    stored = []
    const m = setup()
    await act(async () => {})
    expect(m.bar()).toEqual(['00:00', '00:00', '00:00'])
  })
})
