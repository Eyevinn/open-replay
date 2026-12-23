// #60: a playing clip's red outline and the Clips tab's Total / Played / Left bar.
// A playing clip's red outline and the Clips tab's Total / Played / Left bar: which screen's clip player is read, the speed, and a playlist
// that takes over PGM. A fake client per screen; the page finds the clip again from the player's cue In.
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
vi.mock('../components/WhepVideo', () => ({ WhepVideo: (p: { label?: string; gains?: number[] }) => <div data-testid={`whep-${p.label}`} data-gains={p.gains?.join()} /> }))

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
/** A fake client whose view can change: `set` swaps it and tells the page. */
function liveClient(v: ReplayView) {
  let cur = v
  const subs = new Set<() => void>()
  const f = fakeReplayClient(v)
  const client = { subscribe: (l: () => void) => (subs.add(l), () => void subs.delete(l)), getView: () => cur, send: f.send } as unknown as typeof f.client
  return { client, send: f.send, set: (n: ReplayView) => act(() => { cur = n; subs.forEach((l) => l()) }) }
}

function setup(o: { mode?: 'both' | 'prv' | 'pgm'; pgmView?: ReplayView; prvView?: ReplayView; playlistNow?: number; run?: boolean; runScreen?: 'pgm' | 'prv' } = {}) {
  let going = o.run === true
  localStorage.setItem('open-replay.replay.view', o.mode ?? 'both')
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  const cam = fakeReplayClient(viewOf(1, 1800))
  const a = o.pgmView ? liveClient(o.pgmView) : null
  const b = liveClient(o.prvView ?? viewOf(0, 100, true))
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
        output={o.playlistNow !== undefined || going ? { playlist: { runScreen: o.runScreen, open: null, playing: going ? { id: 'pl1', items: [] } : null, isPlaying: () => true, now: o.playlistNow ?? null, runNow: o.playlistNow ?? null } as unknown as PlaylistCtl, tab: 'clips' } : undefined}
        prvPlayerId="a"
        audioTracks={{ pgm: 3, prv: 3 }}
        pgmPlayerId="a"
      />
    )
  }
  const out = render(<Host />)
  const row = (name: string) => screen.getByText(name, { selector: '.crow .n' }).closest('.crow') as HTMLElement
  const bar = () => ['total', 'played', 'left'].map((k) => out.container.querySelector('.a-pl .tfoot [data-k="' + k + '"]')?.textContent)
  const vid = (id: 'vid' | 'vid2') => out.container.querySelector<HTMLElement>(`#${id}`)!
  const activate = (id: 'vid' | 'vid2') => fireEvent.pointerDown(vid(id))
  /** A playlist run starts or ends (running, paused and held all count as going: `playing` is the run's playlist). */
  const setRun = (on: boolean) => act(() => { going = on; out.rerender(<Host />) })
  return { row, bar, out, activate, a, b, cam, setRun }
}

describe('the headphone mutes while a clip is on PGM (#272)', () => {
  const gains = (screenName: string) => screen.getByTestId(`whep-${screenName}`).dataset.gains
  beforeEach(() => localStorage.setItem('open-replay.replay.mutedTracks', '[2]'))

  it('do not apply to PGM while a clip is on its player, apply to PRV, and apply to PGM again after it', async () => {
    const m = setup({ pgmView: playerView(1, 202, 200, 203) })
    await act(async () => {})
    expect(gains('Program')).toBe('1,1,1')
    expect(gains('Preview')).toBe('1,1,0')
    m.a!.set(viewOf(1, 1800))
    await act(async () => {})
    expect(gains('Program')).toBe('1,1,0')
  })

  it('do not apply to PGM while a playlist runs on it', async () => {
    const m = setup({ mode: 'pgm' })
    await act(async () => {})
    expect(gains('Program')).toBe('1,1,0')
    m.setRun(true)
    expect(gains('Program')).toBe('1,1,1')
    m.setRun(false)
    expect(gains('Program')).toBe('1,1,0')
  })
})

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

  it('a playlist running on PGM is not a clip: no outline, the bar falls back to the selected clip', async () => {
    // PGM's player rolls an entry whose In matches clip 1, but the run is the playlist's
    const m = setup({ mode: 'pgm', pgmView: playerView(1, 102, 100, 110), playlistNow: 0 })
    await act(async () => {})
    expect(m.row('Clip 1').className).not.toContain('playing')
    expect(m.row('Clip 2').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:03', '00:00', '00:03']) // the newest clip is selected
  })

  it('a playlist on PGM with no clip selected: 00:00 throughout', async () => {
    stored = [mk(1, 100, 110)]
    const m = setup({ mode: 'pgm', pgmView: playerView(1, 102, 100, 110), playlistNow: 0 })
    await act(async () => {})
    expect(m.row('Clip 1').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:10', '00:00', '00:10'])
  })

  it('PRV alone on view, Play to PGM (ADR-0013): the clip rolling on PGM\'s player has the outline and the times', async () => {
    // PRV holds clip 1 paused; PGM rolls clip 2 at 50 %, 1 s in
    const m = setup({ mode: 'prv', prvView: playerView(0, 100, 100, 110), pgmView: playerView(0.5, 201, 200, 203) })
    await act(async () => {})
    expect(m.row('Clip 2').className).toContain('playing')
    expect(m.row('Clip 1').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:06', '00:02', '00:04']) // 3 s at 50 %, 1 s in = 2 s played
  })

  it('both on view, a clip rolling on each: the bar and the outline follow the active screen', async () => {
    const m = setup({ mode: 'both', prvView: playerView(1, 102, 100, 110), pgmView: playerView(1, 201, 200, 203) })
    await act(async () => {})
    m.activate('vid2')
    expect(m.row('Clip 1').className).toContain('playing')
    expect(m.row('Clip 2').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:10', '00:02', '00:08'])
    m.activate('vid')
    expect(m.row('Clip 2').className).toContain('playing')
    expect(m.row('Clip 1').className).not.toContain('playing')
    expect(m.bar()).toEqual(['00:03', '00:01', '00:02'])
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

  describe('the frame and the Play colour by screen (#211)', () => {
    const frame = (m: ReturnType<typeof setup>, name: string) => (m.row(name).className.includes('on-pgm') ? 'pgm' : m.row(name).className.includes('on-prv') ? 'prv' : '-')
    const playClass = (m: ReturnType<typeof setup>, name: string) => m.row(name).querySelector('[data-a="play"],[data-a="stop"]')!.className

    it('a clip on PRV has the PRV frame and a clip on PGM the PGM one, whichever screen is active; a playing clip keeps its playing class', async () => {
      const m = setup({ mode: 'both', prvView: playerView(1, 102, 100, 110), pgmView: playerView(1, 201, 200, 203) })
      await act(async () => {})
      for (const id of ['vid2', 'vid'] as const) {
        m.activate(id)
        expect([frame(m, 'Clip 1'), frame(m, 'Clip 2')]).toEqual(['prv', 'pgm'])
      }
    })

    it('a clip held paused on PRV is on PRV: framed, though it does not play', async () => {
      const m = setup({ mode: 'both', prvView: playerView(0, 103) })
      await act(async () => {})
      expect(m.row('Clip 1').className).not.toContain('playing')
      expect(frame(m, 'Clip 1')).toBe('prv')
      expect(frame(m, 'Clip 2')).toBe('-')
    })

    it('a clip on no screen has neither frame, and a playlist run is not a clip', async () => {
      const m = setup({ prvView: undefined })
      await act(async () => {})
      expect([frame(m, 'Clip 1'), frame(m, 'Clip 2')]).toEqual(['-', '-'])
      cleanup()
      const p = setup({ mode: 'pgm', pgmView: playerView(1, 102, 100, 110), playlistNow: 0 })
      await act(async () => {})
      expect([frame(p, 'Clip 1'), frame(p, 'Clip 2')]).toEqual(['-', '-'])
    })

    it('Play is PGM-coloured when PGM is the active screen and PRV-coloured when both screens show and PRV is active', async () => {
      const m = setup({ mode: 'both' })
      await act(async () => {})
      m.activate('vid')
      expect(playClass(m, 'Clip 1')).toBe('more go pgm')
      m.activate('vid2')
      expect(playClass(m, 'Clip 1')).toBe('more go prv')
      expect(playClass(m, 'Clip 2')).toBe('more go prv')
    })

    it('with only PRV on view Play goes to PGM and is PGM-coloured', async () => {
      const m = setup({ mode: 'prv' })
      await act(async () => {})
      expect(playClass(m, 'Clip 1')).toBe('more go pgm')
    })

    it('a playing clip\'s Stop has the colour of the screen it plays on, not the active one', async () => {
      const m = setup({ mode: 'both', prvView: playerView(1, 102, 100, 110), pgmView: playerView(0, 200, 200, 203) })
      await act(async () => {})
      m.activate('vid')
      expect(playClass(m, 'Clip 1')).toBe('more go prv')
    })
  })

  describe('Stop (#65)', () => {
    const btn = (m: ReturnType<typeof setup>, name: string, label: string) => m.row(name).querySelector<HTMLElement>(`button[aria-label="${label}"]`)
    const bar = (m: ReturnType<typeof setup>) => m.out.container.querySelector('.a-pl .tfoot [data-k="left"]')!

    it('a playing clip shows Stop (square icon, title) and the others Play; after a refresh too (nothing held by the page)', async () => {
      const m = setup({ prvView: playerView(1, 102) })
      await act(async () => {})
      const stop = btn(m, 'Clip 1', 'Stop')!
      expect(stop.title).toBe('Stop (PRV)') // the screen in words: the colour alone does not say it
      expect(m.row('Clip 1').title).toBe('Playing on PRV')
      expect(m.row('Clip 2').title).toBe('')
      expect(stop.querySelector('rect')).not.toBeNull()
      expect(btn(m, 'Clip 1', 'Play')).toBeNull()
      expect(btn(m, 'Clip 2', 'Play')).not.toBeNull()
      expect(btn(m, 'Clip 2', 'Stop')).toBeNull()
    })

    it('Stop sends pause to the player the clip plays on and sends nothing else', async () => {
      const m = setup({ prvView: playerView(1, 102) })
      await act(async () => {})
      fireEvent.click(btn(m, 'Clip 1', 'Stop')!)
      expect(m.b.send).toHaveBeenCalledWith({ cmd: 'pause' })
      expect(m.b.send).toHaveBeenCalledTimes(1)
      expect(m.cam.send).not.toHaveBeenCalled()
      await m.b.set(playerView(0, 103)) // the player paused
      expect(btn(m, 'Clip 1', 'Play')).not.toBeNull()
      expect(m.row('Clip 1').className).not.toContain('playing')
    })

    it('PRV alone on view, the clip plays on PGM: Stop pauses PGM\'s player, not PRV\'s', async () => {
      const m = setup({ mode: 'prv', prvView: playerView(0, 100, 100, 110), pgmView: playerView(1, 201, 200, 203) })
      await act(async () => {})
      fireEvent.click(btn(m, 'Clip 2', 'Stop')!)
      expect(m.a!.send).toHaveBeenCalledWith({ cmd: 'pause' })
      expect(m.b.send).not.toHaveBeenCalled()
    })

    it('goes back to Play at the end (the cursor reaches Out), with no click', async () => {
      const m = setup({ prvView: playerView(1, 102) })
      await act(async () => {})
      expect(btn(m, 'Clip 1', 'Stop')).not.toBeNull()
      await m.b.set(playerView(1, 106, 100, 105)) // past the cue's Out
      expect(btn(m, 'Clip 1', 'Play')).not.toBeNull()
      expect(m.row('Clip 1').className).not.toContain('playing')
    })

    it('goes back to Play when the player goes back to live', async () => {
      const m = setup({ prvView: playerView(1, 102) })
      await act(async () => {})
      const v = playerView(1, 102)
      await m.b.set({ ...v, motion: { ...v.motion, live: true } })
      expect(btn(m, 'Clip 1', 'Play')).not.toBeNull()
    })

    it('goes back to Play when another clip replaces it: Stop moves to that clip', async () => {
      const m = setup({ prvView: playerView(1, 102) })
      await act(async () => {})
      await m.b.set(playerView(1, 201, 200, 203))
      expect(btn(m, 'Clip 1', 'Play')).not.toBeNull()
      expect(btn(m, 'Clip 2', 'Stop')).not.toBeNull()
    })

    it('a playlist taking over PGM: no clip shows Stop', async () => {
      const m = setup({ mode: 'pgm', pgmView: playerView(1, 102, 100, 110), playlistNow: 0 })
      await act(async () => {})
      expect(btn(m, 'Clip 1', 'Stop')).toBeNull()
    })

    it('the Clips tab bar has Left coloured while a clip plays, and not paused or with nothing playing', async () => {
      const m = setup({ prvView: playerView(1, 102) })
      await act(async () => {})
      expect(bar(m).classList.contains('on')).toBe(true)
      await m.b.set(playerView(0, 103))
      expect(bar(m).classList.contains('on')).toBe(false)
    })

    it('the program cutting away from the clip on PGM ends its Stop', async () => {
      const m = setup({ mode: 'pgm', pgmView: playerView(1, 202, 200, 203) })
      await act(async () => {})
      expect(btn(m, 'Clip 2', 'Stop')).not.toBeNull()
      await m.a!.set(playerView(0, 202, 200, 203))
      expect(btn(m, 'Clip 2', 'Play')).not.toBeNull()
    })
  })
})

describe('the playing clip\'s progress bar (#122)', () => {
  const width = (el: HTMLElement) => el.querySelector<HTMLElement>('.prog')?.style.width

  it('PRV rolling clip 1 at 50 %, 2 s in: the bar is on that row only, at Played / Total (4 s of 20 s)', async () => {
    const m = setup({ prvView: playerView(0.5, 102) })
    await act(async () => {})
    expect(width(m.row('Clip 1'))).toBe('20%')
    expect(m.row('Clip 2').querySelector('.prog')).toBeNull()
    expect(m.bar()).toEqual(['00:20', '00:04', '00:16']) // the footer's Played agrees
  })

  it('the footer is one segment filled at Played / Total, and no .times box is left (#131)', async () => {
    const m = setup({ prvView: playerView(0.5, 102) })
    await act(async () => {})
    const segs = m.out.container.querySelectorAll<HTMLElement>('.a-pl .tfoot .tseg .s')
    expect(segs).toHaveLength(1)
    expect(segs[0]!.style.flex).toContain('20000')
    expect(segs[0]!.querySelector<HTMLElement>('b')!.style.width).toBe('20%')
    expect(m.out.container.querySelector('.times')).toBeNull()
  })

  it('PGM rolling clip 2: the bar is on its row, not on clip 1', async () => {
    const m = setup({ mode: 'pgm', pgmView: playerView(1, 202, 200, 203) })
    await act(async () => {})
    expect(m.row('Clip 2').querySelector('.prog')).not.toBeNull()
    expect(m.row('Clip 1').querySelector('.prog')).toBeNull()
  })

  it('paused or at the end: no bar on any row', async () => {
    const m = setup({ prvView: playerView(0, 103) })
    await act(async () => {})
    expect(m.out.container.querySelector('.crow .prog')).toBeNull()
  })
})

describe('PRV mode and a playlist run on the Clips tab (#215)', () => {
  const frame = (m: ReturnType<typeof setup>, name: string) => (m.row(name).className.includes('on-pgm') ? 'pgm' : m.row(name).className.includes('on-prv') ? 'prv' : '-')
  const bars = (m: ReturnType<typeof setup>) => m.out.container.querySelectorAll('.crow .prog').length

  it('PRV mode, a clip on PGM: no PGM frame', async () => {
    const m = setup({ mode: 'prv', pgmView: playerView(1, 202, 200, 203), prvView: viewOf(0, 100, true) })
    await act(async () => {})
    expect([frame(m, 'Clip 1'), frame(m, 'Clip 2')]).not.toContain('pgm')
  })

  it('PRV mode, a clip on PRV: the PRV frame', async () => {
    const m = setup({ mode: 'prv', prvView: playerView(0, 103) })
    await act(async () => {})
    expect(frame(m, 'Clip 1')).toBe('prv')
  })

  it('both screens, no run: PGM and PRV frames as before, PGM wins when both hold one clip', async () => {
    const m = setup({ mode: 'both', prvView: playerView(1, 102, 100, 110), pgmView: playerView(1, 201, 200, 203) })
    await act(async () => {})
    expect([frame(m, 'Clip 1'), frame(m, 'Clip 2')]).toEqual(['prv', 'pgm'])
    cleanup()
    const same = setup({ mode: 'both', prvView: playerView(0, 103, 100, 110), pgmView: playerView(0, 103, 100, 110) })
    await act(async () => {})
    expect(frame(same, 'Clip 1')).toBe('pgm')
  })

  it.each([
    ['pgm', ['prv', '-']],
    ['prv', ['-', 'pgm']],
  ] as const)('a playlist run is going on %s (running, paused or held, whichever playlist is open): no frame and no bar on its screen\'s clip, the other screen\'s stays (#307); both return when it ends', async (runScreen, during) => {
    const m = setup({ mode: 'both', prvView: playerView(1, 102, 100, 110), pgmView: playerView(1, 201, 200, 203), run: true, runScreen })
    await act(async () => {})
    expect([frame(m, 'Clip 1'), frame(m, 'Clip 2')]).toEqual(during)
    expect(bars(m)).toBe(1)
    m.setRun(false)
    expect([frame(m, 'Clip 1'), frame(m, 'Clip 2')]).toEqual(['prv', 'pgm'])
    expect(bars(m)).toBeGreaterThan(0)
  })

  it('a playlist run on PRV in PRV mode: no frame, no bar, but the row keeps its playing state and Stop', async () => {
    const m = setup({ mode: 'prv', prvView: playerView(1, 102, 100, 110), run: true, runScreen: 'prv' })
    await act(async () => {})
    expect(frame(m, 'Clip 1')).toBe('-')
    expect(bars(m)).toBe(0)
    expect(m.row('Clip 1').className).toContain('playing')
    expect(m.row('Clip 1').querySelector('[data-a="stop"]')).not.toBeNull()
  })

  it('a clip played on its own keeps its bar', async () => {
    const m = setup({ mode: 'both', prvView: playerView(1, 102, 100, 110) })
    await act(async () => {})
    expect(bars(m)).toBe(1)
  })
})
