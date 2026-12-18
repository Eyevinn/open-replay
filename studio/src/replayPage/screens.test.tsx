import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplayPage } from './ReplayPage'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'
import type { ReplayView } from '../lib/replayV3/types'
import type { Clip, Mark } from '../model'
import type { ClippingCtl } from './useClipping'
import type { MarksCtl } from './useMarks'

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

/** A recording of an hour, played off live at `speed` (0 is paused), the playhead at `at` seconds. */
function viewOf(speed: number, at = 1800, live: boolean | null = false): ReplayView {
  const v = makeView({ motion: { live, speed, cursor: { at: inst(at), frame: { utc: utc(at), frameInSecond: 0 } } } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('open-replay.replay.view', 'both')
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

/** PGM plays at 100 %, clip player B is paused at 0 %. */
function setup({ prvClip = true, mode = 'both', extra = {} }: { prvClip?: boolean; mode?: string; extra?: object } = {}) {
  localStorage.setItem('rp.viewMode', mode)
  const pgm = fakeReplayClient(viewOf(1))
  const b = fakeReplayClient(viewOf(0, 900))
  const out = render(<ReplayPage title="G" client={pgm.client} clientB={b.client} prvClip={prvClip} {...extra} programUrl="p" previewUrl="v" />)
  // The page opens on PRV; these tests were written with PGM active, so they start there.
  if (mode === 'both') fireEvent.pointerDown(out.container.querySelector('#vid')!)
  const vid = (id: 'vid' | 'vid2') => out.container.querySelector<HTMLElement>(`#${id}`)!
  // The fader is a new element after a switch of the active screen, so it is looked up each time.
  const fader = () => {
    const el = out.container.querySelector<HTMLElement>('#fader')!
    el.getBoundingClientRect = () => ({ top: 0, bottom: 1000, height: 1000, left: 0, right: 72, width: 72, x: 0, y: 0, toJSON: () => ({}) })
    Object.defineProperty(el, 'offsetHeight', { value: 1000, configurable: true })
    el.setPointerCapture = vi.fn()
    return el
  }
  const readout = () => out.container.querySelector('#spdV')!.textContent
  const bar = () => {
    const el = document.getElementById('bar')!
    el.getBoundingClientRect = () => ({ left: 100, width: 400, right: 500, top: 0, bottom: 18, height: 18, x: 100, y: 0, toJSON() {} })
    el.setPointerCapture = vi.fn()
    return el
  }
  const prv = () => fireEvent.pointerDown(vid('vid2'))
  const pgmScreen = () => fireEvent.pointerDown(vid('vid'))
  return { ...out, pgm, b, fader, readout, bar, prv, pgmScreen }
}
const key = (k: string, init: object = {}) => fireEvent.keyDown(window, { key: k, ...init })
const none = (...s: { send: { mock: { calls: unknown[] } } }[]) => s.forEach((x) => expect(x.send.mock.calls).toEqual([]))
const cmds = (s: { send: { mock: { calls: unknown[][] } } }) => s.send.mock.calls.map((c) => (c[0] as { cmd: string }).cmd)

describe('PGM active', () => {
  it('Space, J, L and the arrows go to the PGM client only', () => {
    const m = setup()
    key(' ')
    expect(m.pgm.send).toHaveBeenCalledWith({ cmd: 'pause' })
    key('j')
    key('l')
    key('ArrowLeft')
    expect(cmds(m.pgm).length).toBeGreaterThan(1)
    none(m.b)
  })
  it('the buttons go to PGM and show its state', () => {
    const m = setup()
    expect(m.container.querySelector('#playBtn')!.getAttribute('aria-label')).toBe('Pause')
    fireEvent.click(m.container.querySelector('#playBtn')!)
    expect(m.pgm.send).toHaveBeenCalledWith({ cmd: 'pause' })
    none(m.b)
  })
})

describe('PRV active with a clip on PRV (clip player B)', () => {
  it('Space plays B, and nothing goes to PGM', () => {
    const m = setup()
    m.prv()
    key(' ')
    expect(m.b.send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
    none(m.pgm)
  })
  it('shows B paused on the play button', () => {
    const m = setup()
    m.prv()
    expect(m.container.querySelector('#playBtn')!.getAttribute('aria-label')).toBe('Play')
  })
  it('J, K, L, arrows, N and the jump buttons go to B only', () => {
    const m = setup()
    m.prv()
    key('j')
    key('l')
    key('k')
    key('ArrowRight')
    key('ArrowLeft', { shiftKey: true })
    key('n')
    fireEvent.click(m.container.querySelector('.rp-transport button')!)
    expect(cmds(m.b).length).toBeGreaterThanOrEqual(5)
    none(m.pgm)
  })
  it('the timeline scrubs B only', () => {
    const m = setup()
    m.prv()
    const bar = m.bar()
    fireEvent.pointerDown(bar, { clientX: 300, button: 0, pointerId: 1 })
    fireEvent.pointerUp(bar, { clientX: 300, button: 0, pointerId: 1 })
    expect(m.b.send).toHaveBeenCalled()
    none(m.pgm)
  })
  it('the fader ramps B only', () => {
    const m = setup()
    m.prv()
    const y = (p: number) => 986 - (p / 100) * 972 // the fader's travel: 0 % at the bottom, the top is 200 %
    fireEvent.pointerDown(m.fader(), { clientY: y(0), button: 0, pointerId: 1 })
    fireEvent.pointerMove(m.fader(), { clientY: y(80), pointerId: 1 })
    fireEvent.pointerUp(m.fader(), { clientY: y(80), pointerId: 1 })
    expect(cmds(m.b)).toContain('ramp')
    none(m.pgm)
  })
  it('a PGM clip keeps playing: nothing is sent to PGM while PRV is driven, and switching sends nothing', () => {
    const m = setup()
    m.prv()
    key(' ')
    key('ArrowLeft')
    m.pgmScreen()
    m.prv()
    none(m.pgm)
  })
})

describe('switching the active screen', () => {
  it('moves the fader to that screen at once, and back', () => {
    const m = setup()
    expect(m.readout()).toBe('100%')
    m.prv()
    expect(m.readout()).toBe('0%')
    m.pgmScreen()
    expect(m.readout()).toBe('100%')
  })
  it('sends nothing to either client', () => {
    const m = setup()
    m.prv()
    m.pgmScreen()
    none(m.pgm, m.b)
  })
})

describe('each screen follows the player that feeds it (ADR-0007)', () => {
  /** Three players: the cameras (live), clip player A (paused on a clip), clip player B (live); `extra` says which feeds which screen. */
  const feed = (extra: (p: { cams: ReturnType<typeof fakeReplayClient>; a: ReturnType<typeof fakeReplayClient>; b: ReturnType<typeof fakeReplayClient> }) => object) => {
    localStorage.setItem('rp.viewMode', 'both')
    const cams = fakeReplayClient(viewOf(1))
    const a = fakeReplayClient(viewOf(0, 900))
    const b = fakeReplayClient(viewOf(1))
    const out = render(<ReplayPage title="G" client={cams.client} {...extra({ cams, a, b })} programUrl="p" previewUrl="v" />)
    fireEvent.pointerDown(out.container.querySelector('#vid')!) // the page opens on PRV; these start on PGM
    return { cams, a, b, ...out, prv: () => fireEvent.pointerDown(out.container.querySelector('#vid2')!), pgm: () => fireEvent.pointerDown(out.container.querySelector('#vid')!) }
  }
  const back = () => key('ArrowLeft', { shiftKey: true })

  it('PGM drives clip player A while a playlist is on program, and leaves the cameras alone', () => {
    const m = feed(({ a }) => ({ programClient: a.client, prvClient: null }))
    back()
    expect(m.a.send).toHaveBeenCalled()
    expect(m.cams.send).not.toHaveBeenCalled()
  })

  it('after a Take PGM drives clip player B and PRV drives the cameras', () => {
    const m = feed(({ b, cams }) => ({ programClient: b.client, prvClient: cams.client }))
    back() // PGM is active at first
    expect(m.b.send).toHaveBeenCalledTimes(1)
    expect(m.cams.send).not.toHaveBeenCalled()
    m.prv()
    back()
    expect(m.cams.send).toHaveBeenCalledTimes(1)
    expect(m.b.send).toHaveBeenCalledTimes(1)
  })

  it('shows each screen\'s own time: PRV on clip player B is not PGM\'s', () => {
    const m = feed(({ a, b }) => ({ programClient: a.client, prvClient: b.client, prv: { groupId: 'g1', streamId: () => null, angle: null } }))
    const tc = (id: string) => m.container.querySelector(`#${id} .rp-tc`)!.textContent
    // A is paused at 900 s, B is live at 1800 s: two different timecodes.
    expect(tc('vid')).not.toBe(tc('vid2'))
  })

  it('PRV only mirrors PGM when both show the cameras, and sends nothing', () => {
    const m = feed(() => ({ prvClient: null }))
    m.prv()
    back()
    expect(m.cams.send).not.toHaveBeenCalled()
    expect(m.a.send).not.toHaveBeenCalled()
  })
})

describe('PRV on one of its own cameras (ADR-0013)', () => {
  /** PGM plays at 100 %; PRV\'s flow has a cameras\' replay group of its own, paused at 900 s. */
  const setupCamera = () => {
    localStorage.setItem('rp.viewMode', 'both')
    const pgm = fakeReplayClient(viewOf(1))
    const bView = viewOf(0, 900)
    const b = fakeReplayClient(bView)
    const out = render(<ReplayPage title="G" client={pgm.client} prvClient={b.client} prvCamera programUrl="p" previewUrl="v" />)
    return { pgm, b, ...out, prv: () => fireEvent.pointerDown(out.container.querySelector('#vid2')!) }
  }

  it('sends PRV\'s transport to PRV\'s own cameras and nothing to PGM', () => {
    const m = setupCamera()
    m.prv()
    key('ArrowLeft', { shiftKey: true })
    expect(m.b.send).toHaveBeenCalled()
    expect(m.pgm.send).not.toHaveBeenCalled()
  })
})

describe('PRV active on a replay with no PRV flow (an older replay: PRV has no player of its own)', () => {
  it('the keys, buttons, timeline and fader send nothing to either client', () => {
    const m = setup({ prvClip: false })
    m.prv()
    for (const k of [' ', 'j', 'k', 'l', 'n', 'ArrowLeft', 'ArrowRight']) key(k)
    key(' ', { shiftKey: true })
    key('ArrowLeft', { shiftKey: true })
    m.container.querySelectorAll('.rp-transport button').forEach((b) => fireEvent.click(b))
    const bar = m.bar()
    fireEvent.pointerDown(bar, { clientX: 300, button: 0, pointerId: 1 })
    fireEvent.pointerUp(bar, { clientX: 300, button: 0, pointerId: 1 })
    const y = (p: number) => 986 - (p / 100) * 972 // the fader's travel: 0 % at the bottom, the top is 200 %
    fireEvent.pointerDown(m.fader(), { clientY: y(80), button: 0, pointerId: 1 })
    fireEvent.pointerMove(m.fader(), { clientY: y(40), pointerId: 1 })
    fireEvent.pointerUp(m.fader(), { clientY: y(40), pointerId: 1 })
    none(m.pgm, m.b)
  })
  it('PGM still acts on PGM when it is active again', () => {
    const m = setup({ prvClip: false })
    m.prv()
    m.pgmScreen()
    key(' ')
    expect(m.pgm.send).toHaveBeenCalledWith({ cmd: 'pause' })
    none(m.b)
  })
})

const clipOf: Clip = { id: 'clip:1', groupId: 'g1', number: 1, name: 'Clip 1', streamId: 'cam-2', inT: ns(1700), outT: ns(1760), at: 0, durationMs: 60_000, tags: [] }
const markOf: Mark & { n: number } = { id: 'mark:1', groupId: 'g1', t: ns(1750), at: 0, n: 1 }

/** The page's clip edit and marks, as spies: a clip is open on PGM, and the saved clips are drawn as bars. */
function ctls(open: Clip | null = clipOf, markAt = 1750) {
  const clipping: ClippingCtl = {
    inT: null, outT: null, clips: [clipOf], open,
    markIn: vi.fn(), markOut: vi.fn(), openClip: vi.fn(() => Promise.resolve()), closeClip: vi.fn(), leave: vi.fn(), gotoMark: vi.fn(), trim: vi.fn(), preparePlay: vi.fn(() => Promise.resolve()),
  }
  const marks: MarksCtl = { marks: [{ ...markOf, t: ns(markAt) }], drop: vi.fn(), step: vi.fn(), goto: vi.fn(), remove: vi.fn(), clear: vi.fn(() => null) }
  const clip = { name: 'Clip 1', lengthMs: 60_000 }
  return { clipping, marks, extra: { clipping, marks, clip } }
}
const touched = (c: ClippingCtl) => [c.markIn, c.markOut, c.openClip, c.closeClip, c.leave, c.gotoMark, c.trim].forEach((f) => expect(f).not.toHaveBeenCalled())

describe('PRV active: nothing reaches PGM or its clip (part A)', () => {
  it('a clip-bar click opens nothing and sends nothing; there is no clip bar to click', () => {
    const c = ctls(null)
    const m = setup({ prvClip: false, extra: c.extra })
    m.prv()
    expect(m.container.querySelector('.cb')).toBeNull()
    touched(c.clipping)
    none(m.pgm, m.b)
  })
  it('control: with PGM active the clip bar opens the clip', () => {
    const c = ctls(null)
    const m = setup({ extra: c.extra })
    fireEvent.pointerDown(m.container.querySelector('.cb')!, { button: 0, pointerId: 1 })
    expect(c.clipping.openClip).toHaveBeenCalledWith(clipOf)
  })
  it('I and O with a clip open on PGM do nothing', () => {
    const c = ctls()
    const m = setup({ extra: c.extra })
    m.prv()
    key('i')
    key('o')
    fireEvent.click(m.container.querySelector('#markIn')!)
    fireEvent.click(m.container.querySelector('#markOut')!)
    touched(c.clipping)
    none(m.pgm)
  })
  it('M never calls the page\'s PGM mark (PRV marks go through its own client, see screensB.test)', () => {
    const c = ctls()
    const m = setup({ extra: c.extra })
    m.prv()
    key('m')
    expect(c.marks.drop).not.toHaveBeenCalled()
    touched(c.clipping)
    none(m.pgm)
  })
  it('[ and ] go by PRV, on a camera nothing is sent, and the group mark steps are not PGM\'s', () => {
    const c = ctls()
    const m = setup({ prvClip: false, extra: c.extra })
    m.prv()
    key('[', { code: 'BracketLeft' })
    key(']', { code: 'BracketRight' })
    expect(c.marks.step).not.toHaveBeenCalled()
    none(m.pgm, m.b)
  })
  it('[ and ] with a clip on PRV seek B only', () => {
    const c = ctls()
    const m = setup({ extra: c.extra })
    m.prv()
    key(']', { code: 'BracketRight' })
    expect(cmds(m.b)).toEqual(['seek'])
    none(m.pgm)
  })
  it('Esc and the clip tag x do not pause PGM or close its clip', () => {
    const c = ctls()
    const m = setup({ extra: c.extra })
    m.prv()
    key('Escape')
    const x = m.container.querySelector('button[aria-label="Close the clip"]')
    if (x) fireEvent.click(x)
    touched(c.clipping)
    none(m.pgm)
  })
  it('a mark-bar click goes to PRV only: nothing on a camera, B with a clip', () => {
    const c = ctls()
    const m = setup({ prvClip: false, extra: c.extra })
    m.prv()
    fireEvent.pointerDown(m.container.querySelector('.mk')!, { button: 0, pointerId: 1 })
    none(m.pgm, m.b)
    expect(c.marks.goto).not.toHaveBeenCalled()
  })
  it('a mark-bar click with a clip on PRV seeks B only', () => {
    const c = ctls(clipOf, 890) // B's playhead is at 900 s
    const m = setup({ extra: c.extra })
    m.prv()
    fireEvent.pointerDown(m.container.querySelector('.mk')!, { button: 0, pointerId: 1 })
    expect(cmds(m.b)).toEqual(['seek'])
    none(m.pgm)
  })
})
