// #42: where a clip goes. A double-click loads it in PRV (PRV's own clip player), the Play button plays it on PGM, and a clip on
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
let playPlaylist: ReturnType<typeof vi.spyOn>
let stopPlaylist: ReturnType<typeof vi.spyOn>
let clearClip: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  stored = [mk(1, 100, 105), mk(2, 200, 203)]
  lists = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  cue = vi.spyOn(replayApi, 'cueClip').mockResolvedValue({ player: 'a', clipId: 'clip:1', streamId: 'cam-1', playing: false })
  playPlaylist = vi.spyOn(replayApi, 'playPlaylist').mockResolvedValue({ running: true })
  stopPlaylist = vi.spyOn(replayApi, 'stopPlaylist').mockResolvedValue({ running: false })
  clearClip = vi.spyOn(replayApi, 'clearClip').mockResolvedValue({ cleared: true })
  vi.spyOn(replayApi, 'playlistRun').mockResolvedValue({ running: false })
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** PGM at 100 % on camera 1, clip player B paused with a cue. `mode` is the view; the Clips tab shows. */
function setup(mode: 'both' | 'prv' | 'pgm' = 'both', tab: 'clips' | 'playlist' = 'clips', prvCanLoad?: boolean, prvPlayerId?: 'a', pgmPlayerId: 'a' | null = 'a', views: { pgm?: ReplayView; b?: ReplayView } = {}) {
  localStorage.setItem('open-replay.replay.view', mode)
  localStorage.setItem('open-replay.replay.sideTab', tab)
  const pgm = fakeReplayClient(views.pgm ?? viewOf(1, 1800))
  const b = fakeReplayClient(views.b ?? viewOf(0, 100, true))
  const alt = fakeReplayClient(viewOf(1, 1800))
  const programNow = { client: undefined as ReturnType<typeof fakeReplayClient>['client'] | undefined }
  const Host = () => {
    const clipping = useClipping('g1', pgm.client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <ReplayPage
        title="G"
        client={pgm.client}
        clientB={b.client}
        programClient={programNow.client}
        angle="Camera 1"
        clipping={clipping}
        quick={{ groupId: 'g1', streamId: () => 'cam-1', cameraName: (id) => id, card, clipping }}
        side={{ groupId: 'g1', card, cameraName: (id) => id }}
        prv={{ groupId: 'g1', flowGroupId: 'g1-prv', streamId: () => 'cam-3', angle: 'Camera 3' }}
        prvCanLoad={prvCanLoad}
        prvPlayerId={prvPlayerId}
        pgmPlayerId={pgmPlayerId}
      />
    )
  }
  const out = render(<Host />)
  void alt
  // The page opens on PRV; these tests were written with PGM active, so they start there.
  if (mode === 'both') fireEvent.pointerDown(out.container.querySelector('#vid')!)
  const vid = (id: 'vid' | 'vid2') => out.container.querySelector<HTMLElement>(`#${id}`)
  const row = (name: string) => screen.getByText(name, { selector: '.crow .n' }).closest('.crow') as HTMLElement
  const active = () => (vid('vid2')?.classList.contains('act') ? 'prv' : vid('vid')?.classList.contains('act') ? 'pgm' : null)
  const text = (id: 'vid' | 'vid2', sel: string) => vid(id)?.querySelector(sel)?.textContent ?? null
  const rerenderWith = (c: typeof programNow.client) => {
    programNow.client = c
    out.rerender(<Host />)
  }
  return { pgm, b, alt, vid, row, active, text, rerenderWith }
}
const settle = () => act(async () => {})
const toastText = () => getOverlayState().toast.text
const cmds = (c: { send: { mock: { calls: unknown[][] } } }) => c.send.mock.calls.map((x) => (x[0] as { cmd: string }).cmd)

describe('one click and double-click on a clip', () => {
  it('one click only selects: nothing is sent to either client or to the API, the active screen stays, the card says Selected', async () => {
    const m = setup()
    expect(m.active()).toBe('pgm')
    fireEvent.click(m.row('Clip 1'))
    await settle()
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(m.b.send).not.toHaveBeenCalled()
    expect(cue).not.toHaveBeenCalled()
    expect(m.active()).toBe('pgm')
    expect(document.querySelector('.lcl')!.textContent).toBe('Selected')
    expect(document.querySelector('.lcn b')!.textContent).toBe('Clip 1')
    expect(m.row('Clip 1').className).toContain('sel')
  })

  it('a double-click sends the clip to player B with play false, makes PRV active and shows Editing on PRV; PGM gets nothing', async () => {
    const m = setup()
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    expect(cue).toHaveBeenCalledTimes(1)
    expect(cue).toHaveBeenCalledWith('g1-prv', 'clip:1', { player: 'a', play: false, program: true, secondsAfter: 1 }) // PRV's own flow, cut to PRV's program
    expect(m.active()).toBe('prv')
    expect(m.text('vid2', '.rp-ctx span')).toBe('Editing · Clip 1 · 5.0 s')
    expect(m.text('vid', '.rp-ctx')).toBeNull() // PGM's picture has no clip tag
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(toastText()).toBe('')
  })

  it('in PGM-only mode a double-click loads it in PRV, leaves the active screen alone and shows the toast', async () => {
    const m = setup('pgm')
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    expect(cue).toHaveBeenCalledWith('g1-prv', 'clip:1', { player: 'a', play: false, program: true, secondsAfter: 1 }) // PRV's own flow, cut to PRV's program
    expect(toastText()).toBe('Loaded in PRV (hidden: pick Both or PRV to see it)')
    expect(m.active()).toBe('pgm')
    expect(m.vid('vid2')?.style.display).toBe('none')
    expect(m.pgm.send).not.toHaveBeenCalled()
  })

  it('a refused load says so and changes nothing', async () => {
    cue.mockRejectedValueOnce(new Error('Clip player B is not there'))
    const m = setup()
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    expect(toastText()).toBe('Could not load the clip in PRV: Clip player B is not there')
    expect(m.active()).toBe('pgm')
    expect(m.text('vid2', '.rp-ctx')).toBeNull()
  })

  it('× on PRV\'s clip tag closes it on player B only and PRV is on its camera again', async () => {
    const m = setup()
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    fireEvent.click(m.vid('vid2')!.querySelector('.rp-ctx button')!)
    await settle()
    expect(cmds(m.b)).toEqual(['pause', 'uncue'])
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(m.text('vid2', '.rp-ctx')).toBeNull()
  })

  it('Esc with PRV active closes PRV\'s clip on player B only', async () => {
    const m = setup()
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    fireEvent.keyDown(window, { key: 'Escape' })
    await settle()
    expect(cmds(m.b)).toEqual(['pause', 'uncue'])
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(toastText()).toBe('Left the clip')
    expect(m.text('vid2', '.rp-ctx')).toBeNull()
  })

  it('a second double-click replaces the clip on PRV', async () => {
    const m = setup()
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    expect(cue).toHaveBeenLastCalledWith('g1-prv', 'clip:2', { player: 'a', play: false, program: true, secondsAfter: 1 })
    expect(m.text('vid2', '.rp-ctx span')).toBe('Editing · Clip 2 · 3.0 s')
  })
})

describe('Play on a clip row, and Cue on the card, go where the operator is working', () => {
  const play = (m: ReturnType<typeof setup>, name: string) => fireEvent.click(m.row(name).querySelector('[data-a="play"]')!)
  const call = (i = 0) => (cue.mock.calls as unknown[][])[i]![2]

  const flow = (i = 0) => (cue.mock.calls as unknown[][])[i]![0]

  it('with PRV active, Play plays the clip on PRV\'s own flow, cut to PRV\'s program (ADR-0013), and sends nothing to PGM or the cameras', async () => {
    const m = setup()
    fireEvent.pointerDown(m.vid('vid2')!)
    expect(m.active()).toBe('prv')
    play(m, 'Clip 1')
    await settle()
    expect(cue).toHaveBeenCalledTimes(1)
    expect(flow()).toBe('g1-prv')
    expect(call()).toMatchObject({ player: 'a', play: true, program: true })
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(m.active()).toBe('prv')
  })

  it('with the view on PRV only, Play goes on air on PGM\'s clip player with a notice, and nothing is sent to PRV\'s flow or the cameras', async () => {
    const m = setup('prv')
    play(m, 'Clip 1')
    await settle()
    expect(cue).toHaveBeenCalledTimes(1)
    expect(flow()).toBe('g1')
    expect(call()).toMatchObject({ player: 'a', play: true, program: true })
    expect(cue).not.toHaveBeenCalledWith('g1-prv', expect.anything(), expect.anything())
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(m.b.send).not.toHaveBeenCalled()
    expect(toastText()).toBe('Playing Clip 1 on PGM')
    expect(m.active()).toBe('prv')
  })

  it('with PGM only on view, Play goes to PGM with no notice', async () => {
    const m = setup('pgm')
    play(m, 'Clip 1')
    await settle()
    expect(flow()).toBe('g1')
    expect(call()).toMatchObject({ player: 'a', play: true, program: true })
    expect(toastText()).toBe('')
  })

  it('with the view on PRV only, Cue on a clip cues PGM\'s clip player, on air, and a double-click still loads PRV\'s flow (#194)', async () => {
    const m = setup('prv')
    fireEvent.click(screen.getByRole('button', { name: /Cue/ }))
    await settle()
    expect(flow(0)).toBe('g1')
    expect(call(0)).toMatchObject({ player: 'a', play: false, program: true })
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    expect(cue).toHaveBeenCalledTimes(2)
    expect(flow(1)).toBe('g1-prv')
    expect(call(1)).toMatchObject({ player: 'a', play: false, program: true })
    expect(m.pgm.send).not.toHaveBeenCalled()
  })

  it('with the view on PRV only, the transport (Space) still acts on PRV and not on PGM', async () => {
    const m = setup('prv')
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    fireEvent.keyDown(document.body, { key: ' ' })
    await settle()
    expect(m.b.send).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'play' }))
    expect(m.pgm.send).not.toHaveBeenCalled()
  })

  it('with the view on PRV only, the playlist\'s Cue cues PGM\'s clip player (#194)', async () => {
    lists = [{ id: 'p1', name: 'List', groupId: 'g1', autoPlay: true, endAction: 'freeze', items: [{ clipId: 'clip:1', speed: 1, audio: true }] }]
    setup('prv', 'playlist')
    fireEvent.click(document.querySelector('#cuePl')!)
    await settle()
    expect(flow()).toBe('g1')
    expect(call()).toMatchObject({ player: 'a', play: false, program: true })
  })

  it('Play with PRV active goes to PRV\'s own clip player, with PGM having one too', async () => {
    const m = setup('both', 'clips', true, 'a', 'a')
    fireEvent.pointerDown(m.vid('vid2')!)
    play(m, 'Clip 1')
    await settle()
    expect(cue).toHaveBeenCalledTimes(1)
    expect(flow()).toBe('g1-prv')
    expect(call()).toMatchObject({ player: 'a', play: true, program: true })
  })

  it('with PGM active, Play plays the clip on PGM\'s clip player, cut to program, and sends nothing to the cameras (the tiles keep running)', async () => {
    const m = setup()
    play(m, 'Clip 1')
    await settle()
    expect(flow()).toBe('g1')
    expect(call()).toMatchObject({ player: 'a', play: true, program: true })
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(m.b.send).not.toHaveBeenCalled()
    expect(m.active()).toBe('pgm')
  })

  it('on a replay without clip players, Play with PGM active plays through the cameras as before', async () => {
    const m = setup('both', 'clips', true, 'a', null)
    play(m, 'Clip 1')
    await settle()
    expect(cmds(m.pgm)).toEqual(['cue', 'seek', 'play'])
    expect(cue).not.toHaveBeenCalled()
  })

  it('Cue on the Last clip card loads the clip in PRV when PRV is selected, and leaves PGM and the cameras alone', async () => {
    const m = setup()
    fireEvent.pointerDown(m.vid('vid2')!)
    fireEvent.click(screen.getByRole('button', { name: /Cue/ }))
    await settle()
    expect((cue.mock.calls as unknown[][]).map((c) => (c[2] as { player: string; play: boolean; program: boolean; secondsAfter: number }))).toEqual([{ player: 'a', play: false, program: true, secondsAfter: 1 }])
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(m.active()).toBe('prv')
  })

  it('Cue on the Last clip card with PGM selected cues on PGM\'s clip player and cuts it to program, and sends nothing to the cameras (the tiles keep running)', async () => {
    const m = setup()
    fireEvent.pointerDown(m.vid('vid')!)
    fireEvent.click(screen.getByRole('button', { name: /Cue/ }))
    await settle()
    expect((cue.mock.calls as unknown[][])[0]![2]).toMatchObject({ player: 'a', play: false, program: true, secondsAfter: 1 })
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(m.b.send).not.toHaveBeenCalled()
    expect(m.active()).toBe('pgm')
  })

  it('Cue on the Last clip card with PRV selected cues it on PRV\'s own flow, cut to PRV\'s program: PGM\'s flow is not addressed', async () => {
    const m = setup()
    fireEvent.pointerDown(m.vid('vid2')!)
    fireEvent.click(screen.getByRole('button', { name: /Cue/ }))
    await settle()
    expect((cue.mock.calls as unknown[][])[0]![0]).toBe('g1-prv')
    expect((cue.mock.calls as unknown[][])[0]![2]).toMatchObject({ player: 'a', play: false, program: true, secondsAfter: 1 })
  })

  it('on a replay without clip players, Cue with PGM selected cues on the cameras as before', async () => {
    const m = setup('both', 'clips', true, 'a', null)
    fireEvent.pointerDown(m.vid('vid')!)
    fireEvent.click(screen.getByRole('button', { name: /Cue/ }))
    await settle()
    expect(cmds(m.pgm)).toEqual(['cue', 'seek'])
    expect(cue).not.toHaveBeenCalled()
  })
})

describe('a clip on PRV never touches clip player A', () => {
  it('loading, closing and playing around it send nothing to A: no playlist call, and every clip command names player B', async () => {
    const m = setup()
    fireEvent.doubleClick(m.row('Clip 1'))
    await settle()
    fireEvent.click(m.vid('vid2')!.querySelector('.rp-ctx button')!)
    await settle()
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    expect((cue.mock.calls as unknown[][]).map((c) => (c[2] as { player: string }).player)).toEqual(['a', 'a'])
    expect(playPlaylist).not.toHaveBeenCalled()
    expect(stopPlaylist).not.toHaveBeenCalled()
    expect(clearClip).not.toHaveBeenCalled()
    expect(m.pgm.send).not.toHaveBeenCalled()
  })
})

describe('Play playlist starts from the selected row (this page\'s own controller: the running page passes the selected screen\'s)', () => {
  const withList = () => {
    lists = [{ id: 'p1', name: 'List', groupId: 'g1', autoPlay: true, endAction: 'freeze', items: [{ clipId: 'clip:1', speed: 1, audio: true }, { clipId: 'clip:2', speed: 1, audio: true }] }]
  }
  it.each(['prv', 'pgm'] as const)('with %s active: PUT to player A with startIndex 1, cut to program, nothing to either replay client', async (screenId) => {
    withList()
    const m = setup('both', 'playlist')
    fireEvent.pointerDown(m.vid(screenId === 'prv' ? 'vid2' : 'vid')!)
    expect(m.active()).toBe(screenId)
    fireEvent.click(document.querySelector('.prow[data-index="1"] .thumb')!)
    fireEvent.click(document.querySelector('#playPl')!)
    await settle()
    expect(playPlaylist).toHaveBeenCalledWith('g1', 'p1', 'a', expect.objectContaining({ startIndex: 1, program: true }))
    expect(m.active()).toBe(screenId)
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(m.b.send).not.toHaveBeenCalled()
    expect(cue).not.toHaveBeenCalled()
  })
})

describe('Cue on the Playlist tab goes where the operator is working', () => {
  const withList = () => {
    lists = [{ id: 'p1', name: 'List', groupId: 'g1', autoPlay: true, endAction: 'freeze', items: [{ clipId: 'clip:1', speed: 1, audio: true }, { clipId: 'clip:2', speed: 1, audio: true }] }]
  }
  const cueButton = () => screen.getAllByRole('button', { name: /^Cue/ }).find((b) => b.closest('.plbtns, .pl-actions, #sideBody, .sidebody'))!

  it('with PRV selected loads the first entry in PRV, and does not touch PGM, the cameras or a playlist run', async () => {
    withList()
    const m = setup('both', 'playlist')
    fireEvent.pointerDown(m.vid('vid2')!)
    fireEvent.click(cueButton())
    await settle()
    expect((cue.mock.calls as unknown[][]).map((c) => c[1])).toEqual(['clip:1'])
    expect((cue.mock.calls as unknown[][])[0]![2]).toMatchObject({ player: 'a', play: false })
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(playPlaylist).not.toHaveBeenCalled()
    expect(stopPlaylist).not.toHaveBeenCalled()
    expect(m.active()).toBe('prv')
  })

  it('with PRV selected and no clip player in PRV\'s flow, says so and changes nothing: it does not cue on PGM', async () => {
    withList()
    const m = setup('both', 'playlist', false)
    fireEvent.pointerDown(m.vid('vid2')!)
    fireEvent.click(cueButton())
    await settle()
    expect(toastText()).toMatch(/no clip player/)
    expect(cue).not.toHaveBeenCalled()
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(playPlaylist).not.toHaveBeenCalled()
  })

  it('with PRV selected loads the entry on clip player A when A is PRV\'s player (B is on program)', async () => {
    withList()
    const m = setup('both', 'playlist', true, 'a')
    fireEvent.pointerDown(m.vid('vid2')!)
    fireEvent.click(cueButton())
    await settle()
    expect((cue.mock.calls as unknown[][])[0]![2]).toMatchObject({ player: 'a', play: false })
    expect(m.pgm.send).not.toHaveBeenCalled()
  })

  it('with PGM selected it cues the first entry on PGM\'s clip player and cuts it to program, and nothing is cued on the cameras', async () => {
    withList()
    const m = setup('both', 'playlist')
    fireEvent.pointerDown(m.vid('vid')!)
    fireEvent.click(cueButton())
    await settle()
    expect((cue.mock.calls as unknown[][]).map((c) => c[1])).toEqual(['clip:1'])
    expect((cue.mock.calls as unknown[][])[0]![2]).toMatchObject({ player: 'a', play: false, program: true, secondsAfter: 1 })
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(playPlaylist).not.toHaveBeenCalled()
  })
})


describe('Play playlist follows the selected screen', () => {
  const withList = () => {
    lists = [{ id: 'p1', name: 'List', groupId: 'g1', autoPlay: true, endAction: 'freeze', items: [{ clipId: 'clip:1', speed: 1, audio: true }, { clipId: 'clip:2', speed: 1, audio: true }] }]
  }
  const playButton = () => screen.getByRole('button', { name: /Play playl/ })

  it('with PGM selected runs on clip player A and cuts it to program', async () => {
    withList()
    const m = setup('both', 'playlist')
    fireEvent.pointerDown(m.vid('vid')!)
    fireEvent.click(playButton())
    await settle()
    expect(playPlaylist).toHaveBeenCalledWith('g1', 'p1', 'a', expect.objectContaining({ program: true }))
  })
})

describe('with only PRV on view, Cue goes to PGM and the next Space rolls it (#194)', () => {
  const flow = (i = 0) => (cue.mock.calls as unknown[][])[i]![0]
  // PRV has a clip on its player B (a double-click), so Space on PRV has a player to drive.
  const withPrvClip = async (m: ReturnType<typeof setup>) => {
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    cue.mockClear()
  }
  const cueBtn = () => screen.getByRole('button', { name: /Cue/ })
  const space = (o: { shiftKey?: boolean } = {}) => fireEvent.keyDown(document.body, { key: ' ', ...o })
  const withList = () => {
    lists = [{ id: 'p1', name: 'List', groupId: 'g1', autoPlay: true, endAction: 'freeze', items: [{ clipId: 'clip:2', speed: 1, audio: true }, { clipId: 'clip:1', speed: 1, audio: true }] }]
  }

  it('a clip Cue goes to PGM\'s player only, with the on-air notice, and PRV stays selected', async () => {
    const m = setup('prv')
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    expect(cue).toHaveBeenCalledTimes(1)
    expect(cue).toHaveBeenCalledWith('g1', 'clip:1', expect.objectContaining({ player: 'a', play: false, program: true }))
    expect(m.b.send).not.toHaveBeenCalled()
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(toastText()).toBe('Cued Clip 1 on PGM (on air). Space rolls it.')
    expect(m.active()).toBe('prv')
  })

  it('the playlist Cue cues the selected entry on PGM with the on-air notice, and lights when PGM holds the entry', async () => {
    withList()
    const m = setup('prv', 'playlist', undefined, undefined, 'a', { pgm: viewOf(0, 200, true), b: viewOf(1, 1800) })
    fireEvent.click(document.querySelector('#cuePl')!)
    await settle()
    expect(cue).toHaveBeenCalledWith('g1', 'clip:2', expect.objectContaining({ player: 'a', play: false, program: true }))
    expect(m.b.send).not.toHaveBeenCalled()
    expect(toastText()).toBe('Cued Clip 2 on PGM (on air). Space rolls it.')
    expect(m.active()).toBe('prv')
  })

  it('the Cue button follows PGM\'s view, not PRV\'s, in PRV-only view', async () => {
    withList()
    setup('prv', 'playlist', undefined, undefined, 'a', { pgm: viewOf(0, 200, true), b: viewOf(1, 1800) })
    expect(document.querySelector('#cuePl')!.className).toBe('on')
    cleanup()
    setup('prv', 'playlist', undefined, undefined, 'a', { pgm: viewOf(1, 1800), b: viewOf(0, 200, true) })
    expect(document.querySelector('#cuePl')!.className).toBe('')
  })

  it('the first Space rolls PGM only, and the second goes to PRV', async () => {
    const m = setup('prv')
    await withPrvClip(m)
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    space()
    await settle()
    expect(m.pgm.send).toHaveBeenCalledTimes(1)
    expect(m.pgm.send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
    expect(m.b.send).not.toHaveBeenCalled()
    space()
    await settle()
    expect(m.pgm.send).toHaveBeenCalledTimes(1)
    expect(cmds(m.b)).toEqual(['play'])
  })

  it('after the Cue, Shift+Space goes back to live on PRV and does not use up the one-shot', async () => {
    const m = setup('prv')
    await withPrvClip(m)
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    space({ shiftKey: true })
    await settle()
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(cmds(m.b)).toContain('live')
  })

  it('after the Cue, K and L still drive PRV, and the next Space still rolls PGM', async () => {
    const m = setup('prv')
    await withPrvClip(m)
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    fireEvent.keyDown(document.body, { key: 'k' })
    fireEvent.keyUp(document.body, { key: 'k' })
    fireEvent.keyDown(document.body, { key: 'l' })
    await settle()
    expect(cmds(m.b)).toContain('pause')
    expect(cmds(m.b).length).toBeGreaterThan(1)
    expect(m.pgm.send).not.toHaveBeenCalled()
    space()
    await settle()
    expect(m.pgm.send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
  })

  it('the Play / pause button is not overridden: it drives PRV, and the Space after it still rolls PGM', async () => {
    const m = setup('prv')
    await withPrvClip(m)
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    fireEvent.click(document.querySelector('#playBtn')!)
    await settle()
    expect(cmds(m.b)).toEqual(['play'])
    expect(m.pgm.send).not.toHaveBeenCalled()
    space()
    await settle()
    expect(m.pgm.send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
  })

  it('the one-shot is dropped when the view changes to Both', async () => {
    const m = setup('prv')
    await withPrvClip(m)
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    fireEvent.click(screen.getByRole('button', { name: /^PGM/ }))
    await settle()
    fireEvent.pointerDown(m.vid('vid2')!)
    space()
    await settle()
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(cmds(m.b)).toEqual(['play'])
  })

  it('the one-shot is dropped when the clip leaves PGM\'s player (a Take or a camera cut)', async () => {
    const m = setup('prv')
    await withPrvClip(m)
    m.rerenderWith(m.alt.client)
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    m.rerenderWith(m.pgm.client)
    await settle()
    space()
    await settle()
    expect(m.alt.send).not.toHaveBeenCalled()
    expect(cmds(m.b)).toEqual(['play'])
  })

  it('a later Play or double-click drops it', async () => {
    const m = setup('prv')
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    fireEvent.doubleClick(m.row('Clip 2'))
    await settle()
    space()
    await settle()
    expect(m.pgm.send).not.toHaveBeenCalled()
    expect(cmds(m.b)).toEqual(['play'])
  })

  it('with both screens on view, Cue is as before: PRV selected cues PRV\'s flow, PGM selected cues PGM, and Space drives the selected screen', async () => {
    const m = setup('both')
    fireEvent.pointerDown(m.vid('vid2')!)
    fireEvent.click(m.row('Clip 1'))
    fireEvent.click(cueBtn())
    await settle()
    expect(flow(0)).toBe('g1-prv')
    expect(toastText()).toBe('Cued Clip 1 in PRV. Space rolls it.')
    space()
    await settle()
    expect(cmds(m.b)).toEqual(['play'])
    expect(m.pgm.send).not.toHaveBeenCalled()
    fireEvent.pointerDown(m.vid('vid')!)
    fireEvent.click(cueBtn())
    await settle()
    expect(flow(1)).toBe('g1')
    expect(toastText()).toBe('Cued Clip 1 on PGM. Space rolls it.')
  })
})
