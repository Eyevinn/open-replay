// Take (ADR-0019): what the page holds per screen (the clip cued on a clip player, the edit of it) follows the GROUP.
// (Setup copied from prvClips.test.tsx.) Old: // #42: where a clip goes. A double-click loads it in PRV (PRV's own clip player), the Play button plays it on PGM, and a clip on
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

function setup() {
  localStorage.setItem('open-replay.replay.view', 'both')
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  const pgm = fakeReplayClient(viewOf(1, 1800))
  const b = fakeReplayClient(viewOf(0, 100, true))
  const Host = ({ onAir }: { onAir: 'a' | 'b' }) => {
    const clipping = useClipping('g1', pgm.client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <ReplayPage
        title="G"
        client={pgm.client}
        clientB={b.client}
        angle="Camera 1"
        clipping={clipping}
        quick={{ groupId: 'g1', streamId: () => 'cam-1', cameraName: (id) => id, card, clipping }}
        side={{ groupId: 'g1', card, cameraName: (id) => id }}
        prv={{ groupId: 'g1', flowGroupId: 'g1-prv', streamId: () => 'cam-3', angle: 'Camera 3' }}
        pgmPlayerId="a"
        take={{ run: () => {}, busy: false, onAir }}
      />
    )
  }
  const out = render(<Host onAir="a" />)
  fireEvent.pointerDown(out.container.querySelector('#vid')!) // PGM active
  const vid = (id: 'vid' | 'vid2') => out.container.querySelector<HTMLElement>(`#${id}`)
  const row = (name: string) => screen.getByText(name, { selector: '.crow .n' }).closest('.crow') as HTMLElement
  const prvTag = () => vid('vid2')?.querySelector('.rp-ctx span')?.textContent ?? null
  const take = async (onAir: 'a' | 'b') => {
    out.rerender(<Host onAir={onAir} />)
    await act(async () => {})
  }
  return { pgm, b, vid, row, prvTag, take }
}
const settle = () => act(async () => {})
const cmds = (c: { send: { mock: { calls: unknown[][] } } }) => c.send.mock.calls.map((x) => (x[0] as { cmd: string }).cmd)

describe('what each screen holds goes with its group on a Take', () => {
  it('a clip cued on PGM is PRV\'s cued clip after the Take, and it is not forgotten', async () => {
    const m = setup()
    fireEvent.click(m.row('Clip 1').querySelector('[data-a="play"]')!) // plays on PGM's player
    await settle()
    expect(m.prvTag()).toBeNull()
    await m.take('b')
    expect(m.prvTag()).toBe('Editing \u00b7 Clip 1 \u00b7 5.0 s')
    await m.take('b') // nothing changes without another swap
    expect(m.prvTag()).toBe('Editing \u00b7 Clip 1 \u00b7 5.0 s')
  })

  it('the clip PRV was editing went to PGM: its edit is dropped, sending nothing to the player that is PRV\'s now', async () => {
    const m = setup()
    fireEvent.pointerDown(m.vid('vid2')!)
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    expect(m.prvTag()).toBe('Editing \u00b7 Clip 2 \u00b7 3.0 s')
    m.b.send.mockClear()
    await m.take('b')
    expect(m.prvTag()).toBeNull()
    expect(cmds(m.b)).toEqual([])
    expect(m.pgm.send).not.toHaveBeenCalled()
  })

  it('swaps both ways: PGM\'s clip to PRV and PRV\'s to PGM at once', async () => {
    const m = setup()
    fireEvent.click(m.row('Clip 1').querySelector('[data-a="play"]')!)
    await settle()
    fireEvent.pointerDown(m.vid('vid2')!)
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    await m.take('b')
    expect(m.prvTag()).toBe('Editing \u00b7 Clip 1 \u00b7 5.0 s')
  })
})
