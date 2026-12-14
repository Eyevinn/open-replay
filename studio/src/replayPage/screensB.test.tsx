// Part B of #41: Mark In / Out, Replay / Clip, the camera tiles, Esc and the picture's overlays, per screen.
// A fake client per screen: every test says which client received which command, with PRV and with PGM active.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplayPage } from './ReplayPage'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'
import * as replayApi from '../lib/replayApi'
import type { ReplayView } from '../lib/replayV3/types'
import { actions } from '../state/store'
import { useClipping } from './useClipping'
import { useCardClip } from './useCardClip'
import { useMarks } from './useMarks'
import type { QuickProps } from './QuickPanel'
import { stripFor } from './testStrip'

vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * (SEC / 1000n)).toString()
const utc = (s: number) => new Date(Date.parse('2026-01-01T12:00:00.000Z') + s * 1000).toISOString()
const inst = (s: number) => ({ t: ns(s), utc: utc(s) })

/** A recording of an hour, played at `speed` (0 is paused), the playhead at `at` seconds; `cue` holds a clip cue. */
function viewOf(speed: number, at = 1800, live: boolean | null = false, cue = false): ReplayView {
  const v = makeView({ motion: { live, speed, cursor: { at: inst(at), frame: { utc: utc(at), frameInSecond: 0 } }, ...(cue ? { cue: { in: inst(at), out: inst(at + 30), endAction: 'freeze' } } : {}) } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}

const sources = [
  { index: 0, label: 'Camera 1' },
  { index: 1, label: 'Camera 2' },
  { index: 2, label: 'Camera 3' },
]
const api: string[] = []
let saveClip: ReturnType<typeof vi.spyOn>
let addMark: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('open-replay.replay.view', 'both')
  api.length = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  // Each screen is a flow of its own (ADR-0013): PGM's is addressed by the group id, PRV's by the id with `-prv`.
  vi.spyOn(replayApi, 'cutToProgram').mockImplementation(async (g, i) => (api.push(g === 'g1' ? `cut ${i}` : `cut ${g} ${i}`), { program: i }))
  saveClip = vi.spyOn(actions, 'saveClip').mockImplementation(async (c) => ({ id: 'clip:9', number: 9, name: 'Clip 9', tags: [], ...c }) as never)
  addMark = vi.spyOn(actions, 'addMark').mockReturnValue('mark:9')
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A `mark` command answers with the frame on screen: `at` seconds. */
const withMark = (c: { send: ReturnType<typeof vi.fn> }, at: number) =>
  c.send.mockImplementation(async (cmd: { cmd: string }) => ({ motion: null, clientRef: null, mark: cmd.cmd === 'mark' ? { at: inst(at), frame: null } : null }))

interface Opts {
  prvClip?: boolean
  pgmView?: ReplayView
  bView?: ReplayView
  quick?: boolean
  clip?: { name: string; lengthMs: number }
}

/** PGM at 100 % on camera 1 (index 0), clip player B at 0 %, camera 3 (index 2) on PRV's own program. Both screens show. */
function setup({ prvClip = true, pgmView = viewOf(1), bView = viewOf(0, 900), quick = false, clip }: Opts = {}) {
  localStorage.setItem('rp.viewMode', 'both')
  const pgm = fakeReplayClient(pgmView)
  const b = fakeReplayClient(bView)
  withMark(pgm, 1700)
  withMark(b, 880)
  const ids = ['cam-1', 'cam-2', 'cam-3']
  const cardRef: { current: ReturnType<typeof useCardClip> | null } = { current: null }
  const Host = () => {
    const clipping = useClipping('g1', pgm.client, () => 'cam-1', { view: pgmView })
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    cardRef.current = card
    const marks = useMarks('g1', pgm.client, pgmView, clipping.gotoMark)
    const q: QuickProps | undefined = quick ? { groupId: 'g1', streamId: () => 'cam-1', cameraName: (id) => id, card, clipping } : undefined
    return (
      <ReplayPage
        title="G"
        client={pgm.client}
        clientB={b.client}
        prvClip={prvClip}
        programUrl="p"
        previewUrl="v"
        angle="Camera 1"
        clipping={clipping}
        marks={marks}
        clip={clip}
        quick={q}
        prv={{ groupId: 'g1', flowGroupId: 'g1-prv', streamId: () => ids[2]!, angle: 'Camera 3' }}
        angles={{ groupId: 'g1', sources, strip: stripFor(sources), program: 0 }}
        prvAngles={{ groupId: 'g1-prv', sources, strip: stripFor(sources), program: 2 }}
      />
    )
  }
  const out = render(<Host />)
  // The page opens on PRV; these tests were written with PGM active, so they start there.
  fireEvent.pointerDown(out.container.querySelector('#vid')!)
  const vid = (id: 'vid' | 'vid2') => out.container.querySelector<HTMLElement>(`#${id}`)!
  const prv = () => fireEvent.pointerDown(vid('vid2'))
  const pgmScreen = () => fireEvent.pointerDown(vid('vid'))
  // Both flows' strips stay mounted; the other one is display:none.
  const tile = (i: number) => screen.getAllByTestId(`angle-${i}`).find((t) => (t.closest('#angles') as HTMLElement | null)?.style.display !== 'none')!
  const text = (id: 'vid' | 'vid2', sel: string) => vid(id).querySelector(sel)?.textContent ?? null
  return { ...out, pgm, b, prv, pgmScreen, tile, vid, text }
}
const key = (k: string, init: object = {}) => fireEvent.keyDown(window, { key: k, ...init })
const none = (...s: { send: { mock: { calls: unknown[] } } }[]) => s.forEach((x) => expect(x.send.mock.calls).toEqual([]))
const cmds = (s: { send: { mock: { calls: unknown[][] } } }) => s.send.mock.calls.map((c) => (c[0] as { cmd: string }).cmd)
const flag = (name: 'in' | 'out') => document.querySelector(`.io.${name}`)
const settle = () => act(async () => {})

describe('camera tiles keep their own size', () => {
  // #56 made the tiles grow to fill the room with both screens showing. In this build they keep the small single row: the filled strip
  // grew to two rows of large tiles and overflowed its panel in a small window, and its size changed between loads.
  it('the tiles do not fill the panel, whichever screens show', () => {
    const m = setup()
    const angles = () => m.container.querySelector('#angles')!
    expect(angles().classList.contains('fill')).toBe(false)
    fireEvent.click(screen.getByTitle('Hide PRV'))
    expect(angles().classList.contains('fill')).toBe(false)
    fireEvent.click(screen.getByTitle('Show PRV'))
    expect(angles().classList.contains('fill')).toBe(false)
  })
})

describe('camera tiles and keys 1 to 9', () => {
  it('with PRV active a click cuts PRV\'s own flow, and sends nothing to either client or to PGM\'s flow', async () => {
    const m = setup()
    m.prv()
    fireEvent.click(m.tile(1))
    await settle()
    expect(api).toEqual(['cut g1-prv 1'])
    none(m.pgm, m.b)
  })
  it('with PRV active, keys 1 to 9 cut PRV\'s flow', async () => {
    const m = setup()
    m.prv()
    key('1')
    key('2')
    await settle()
    expect(api).toEqual(['cut g1-prv 0', 'cut g1-prv 1'])
    none(m.pgm, m.b)
  })
  it('with PRV active the camera already on PRV\'s program is not sent again', async () => {
    const m = setup()
    m.prv()
    key('3')
    await settle()
    expect(api).toEqual([])
  })
  it('with PGM active a click cuts the camera straight to PGM\'s program, and PRV\'s flow is not touched', async () => {
    const m = setup()
    fireEvent.click(m.tile(1))
    await settle()
    expect(api).toEqual(['cut 1'])
    none(m.pgm, m.b)
  })
  it('with PGM active a key cuts the camera straight to program', async () => {
    const m = setup()
    key('2')
    await settle()
    expect(api).toEqual(['cut 1'])
  })
  it('the highlighted tile is the active screen\'s camera, and follows a switch', () => {
    const m = setup()
    expect(m.tile(0).className).toContain('on')
    expect(m.tile(2).className).not.toContain('on')
    m.prv()
    expect(m.tile(2).className).toContain('on')
    expect(m.tile(0).className).not.toContain('on')
    m.pgmScreen()
    expect(m.tile(0).className).toContain('on')
  })
  it('works the same with PRV on a camera (no clip on PRV)', async () => {
    const m = setup({ prvClip: false })
    m.prv()
    fireEvent.click(m.tile(0))
    await settle()
    expect(api).toEqual(['cut g1-prv 0'])
    none(m.pgm, m.b)
  })
})

describe('Mark In and Mark Out, per screen', () => {
  it('with PRV active (clip on PRV) I sends mark to B only, and shows PRV\'s In on the timeline', async () => {
    const m = setup()
    m.prv()
    key('i')
    await settle()
    expect(cmds(m.b)).toEqual(['mark'])
    none(m.pgm)
    expect(flag('in')).not.toBeNull()
  })
  it('with PRV active, In then Out saves a clip of PRV\'s camera and PRV\'s times, and the flags clear', async () => {
    const m = setup()
    m.prv()
    key('i')
    await settle()
    withMark(m.b, 890)
    key('o')
    await settle()
    expect(saveClip).toHaveBeenCalledTimes(1)
    expect(saveClip.mock.calls[0]![0]).toMatchObject({ groupId: 'g1', streamId: 'cam-3', inT: ns(880), outT: ns(890) })
    expect(cmds(m.b)).toEqual(['mark', 'mark'])
    none(m.pgm)
    expect(flag('in')).toBeNull()
  })
  it('each screen keeps its own unsaved In until saved', async () => {
    const m = setup()
    m.prv()
    key('i') // PRV: In at 880 s
    await settle()
    expect(flag('in')).not.toBeNull()
    m.pgmScreen()
    expect(flag('in')).toBeNull() // PGM has none
    key('i') // PGM: In at 1700 s
    await settle()
    expect(cmds(m.pgm)).toEqual(['mark'])
    expect(flag('in')).not.toBeNull()
    m.prv()
    expect(flag('in')!.getAttribute('title')).toContain('In ') // still PRV's own
    withMark(m.b, 890)
    key('o') // saves PRV's clip with PRV's In, not PGM's
    await settle()
    expect(saveClip.mock.calls[0]![0]).toMatchObject({ streamId: 'cam-3', inT: ns(880), outT: ns(890) })
    m.pgmScreen()
    expect(flag('in')).not.toBeNull() // PGM's In is still set
  })
  it('with PGM active I and O use the PGM client only and save the PGM camera', async () => {
    const m = setup()
    key('i')
    await settle()
    withMark(m.pgm, 1710)
    key('o')
    await settle()
    expect(cmds(m.pgm)).toEqual(['mark', 'mark'])
    none(m.b)
    expect(saveClip.mock.calls[0]![0]).toMatchObject({ streamId: 'cam-1', inT: ns(1700), outT: ns(1710) })
  })
  it('on a camera PRV has no time: I and O send nothing and set no flag', async () => {
    const m = setup({ prvClip: false })
    m.prv()
    key('i')
    key('o')
    fireEvent.click(m.container.querySelector('#markIn')!)
    await settle()
    none(m.pgm, m.b)
    expect(flag('in')).toBeNull()
    expect(saveClip).not.toHaveBeenCalled()
  })
  it('M with PRV active (clip on PRV) marks on B only, with PRV\'s time', async () => {
    const m = setup()
    m.prv()
    key('m')
    await settle()
    expect(cmds(m.b)).toEqual(['mark'])
    none(m.pgm)
    expect(addMark).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'g1', t: ns(880) }))
  })
  it('M on a camera with PRV active sends nothing', async () => {
    const m = setup({ prvClip: false })
    m.prv()
    key('m')
    await settle()
    none(m.pgm, m.b)
    expect(addMark).not.toHaveBeenCalled()
  })
  it('M with PGM active marks on PGM only', async () => {
    const m = setup()
    key('m')
    await settle()
    expect(cmds(m.pgm)).toEqual(['mark'])
    none(m.b)
  })
})

describe('Replay and Clip', () => {
  it('with PRV active (clip on PRV) Replay seeks on B and moves PRV\'s fader, PGM gets nothing', () => {
    const m = setup({ quick: true })
    m.prv()
    fireEvent.click(m.container.querySelector('#qReplay')!)
    expect(m.b.send).toHaveBeenCalledWith({ cmd: 'seek', to: { from_live_ms: 10_000 }, speed: 0.5 })
    none(m.pgm)
    expect(m.text('vid2', '.rp-angtxt')).toBe('Angle: Camera 3 – 0.50x') // PRV's set speed moved
    expect(m.text('vid', '.rp-angtxt')).toBe('Angle: Camera 1 – 1.0x')
  })
  it('with PRV active on a camera Replay sends nothing', () => {
    const m = setup({ quick: true, prvClip: false })
    m.prv()
    fireEvent.click(m.container.querySelector('#qReplay')!)
    none(m.pgm, m.b)
  })
  it('with PRV active Clip saves PRV\'s camera, and sends nothing', async () => {
    const m = setup({ quick: true, prvClip: false })
    m.prv()
    await act(async () => void fireEvent.click(m.container.querySelector('#qClip')!))
    expect(saveClip.mock.calls[0]![0]).toMatchObject({ streamId: 'cam-3' })
    none(m.pgm, m.b)
  })
  it('with PGM active Replay seeks on PGM only, and Clip saves the PGM camera', async () => {
    const m = setup({ quick: true })
    fireEvent.click(m.container.querySelector('#qReplay')!)
    expect(m.pgm.send).toHaveBeenCalledWith({ cmd: 'seek', to: { from_live_ms: 10_000 }, speed: 0.5 })
    none(m.b)
    await act(async () => void fireEvent.click(m.container.querySelector('#qClip')!))
    expect(saveClip.mock.calls[0]![0]).toMatchObject({ streamId: 'cam-1' })
  })
})

describe('Esc on the active screen only', () => {
  it('with PRV active and a clip cued on B, Esc pauses and uncues B and sends nothing to PGM', async () => {
    const m = setup({ bView: viewOf(0, 900, false, true) })
    m.prv()
    key('Escape')
    await settle()
    expect(cmds(m.b)).toEqual(['pause', 'uncue'])
    none(m.pgm)
  })
  it('with PGM active and a clip on PGM, Esc pauses PGM only', async () => {
    const m = setup({ clip: { name: 'Clip 1', lengthMs: 5000 }, bView: viewOf(0, 900, false, true) })
    key('Escape')
    await settle()
    expect(cmds(m.pgm)).toEqual(['pause'])
    none(m.b)
  })
  it('with PRV active and nothing on B, Esc sends nothing, and it does not close PGM\'s clip', async () => {
    const m = setup({ pgmView: viewOf(0, 1700, false, true) })
    m.prv()
    key('Escape')
    await settle()
    none(m.pgm, m.b)
  })
  it('with PRV on a camera, Esc sends nothing', async () => {
    const m = setup({ prvClip: false, bView: viewOf(0, 900, false, true) })
    m.prv()
    key('Escape')
    await settle()
    none(m.pgm, m.b)
  })
})

describe('each screen\'s overlays', () => {
  it('PRV shows its own tag, timecode and angle text, PGM its own', () => {
    const m = setup({ pgmView: viewOf(1, 1800, true), bView: viewOf(0, 900, false, true) })
    expect(m.text('vid', '.rp-live')).toBe('LIVE')
    expect(m.text('vid2', '.rp-live')).toBe('Cued')
    expect(m.text('vid', '.rp-angtxt')).toBe('Angle: Camera 1 – 1.0x')
    expect(m.text('vid2', '.rp-angtxt')).toBe('Angle: Camera 3 – 1.0x') // paused: the PRV fader's set speed, 100 %
    expect(m.text('vid', '.rp-tc')).not.toBe(m.text('vid2', '.rp-tc'))
  })
  it('a paused PRV does not pull PGM\'s tag along', () => {
    const m = setup({ pgmView: viewOf(1, 1800, false), bView: viewOf(0, 900, false) })
    expect(m.text('vid', '.rp-live')).toMatch(/^Replay 100%/)
    expect(m.text('vid2', '.rp-live')).toMatch(/^Paused/)
  })
  it('the overlays do not depend on which screen is active', () => {
    const m = setup({ pgmView: viewOf(1, 1800, true), bView: viewOf(0, 900, false, true) })
    const before = [m.text('vid', '.rp-live'), m.text('vid2', '.rp-live')]
    m.prv()
    expect([m.text('vid', '.rp-live'), m.text('vid2', '.rp-live')]).toEqual(before)
  })
})
