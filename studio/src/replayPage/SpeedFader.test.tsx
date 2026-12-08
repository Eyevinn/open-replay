import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CATCH, dragStep, EXIT, nearestStep, p2s, rampMs, s2p } from './faderMath'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { LIVE_FASTER_TOAST, SpeedFader } from './SpeedFader'
import { useSetSpeed } from './speedState'
import { Transport } from './Transport'
import { Viewer } from './Viewer'
import { fakeReplayClient, makeView } from './testView'
import type { ReplayView } from '../lib/replayV3/types'

describe('fader maths', () => {
  it('puts the steps at 20, 40, 80 and 100 percent of the travel', () => {
    expect([25, 50, 100, 200].map(s2p)).toEqual([20, 40, 80, 100])
    expect(p2s(s2p(150))).toBeCloseTo(150)
  })
  it('catches within 4 and holds to 7', () => {
    expect(CATCH).toBe(4)
    expect(EXIT).toBe(7)
    expect(dragStep(s2p(50) + 3.9, null, false)).toEqual({ value: 50, stuck: 50, pulse: true })
    expect(dragStep(s2p(50) + 5, null, false).stuck).toBeNull()
    expect(dragStep(s2p(50) + 7, 50, false)).toMatchObject({ value: 50, pulse: false })
    expect(dragStep(s2p(50) + 7.5, 50, false).stuck).toBeNull()
    expect(dragStep(s2p(50) + 2, 50, true)).toMatchObject({ stuck: null, pulse: false })
  })
  it('lands on the nearest step along the travel and times the ramp', () => {
    expect(nearestStep(160)).toBe(200)
    expect(nearestStep(140)).toBe(100)
    expect(nearestStep(60)).toBe(50)
    expect(nearestStep(10)).toBe(0)
    expect(rampMs(100, 50)).toBe(510)
    expect(rampMs(50, 25)).toBe(360)
    expect(rampMs(0, 100)).toBe(600)
    expect(rampMs(100, 25)).toBe(600)
  })
})

const LIVE = () => makeView({ motion: { live: true, speed: 1 } })
const PAUSED = () => makeView({ motion: { live: false, speed: 0 } })
const PLAYING = (sp: number) => makeView({ motion: { live: false, speed: sp } })

function mount(v: ReplayView, initial = 1) {
  const { client, send } = fakeReplayClient(v)
  let cur = v
  const caps: { speed: () => number } = { speed: () => initial }
  const Host = () => {
    const [sp, setSp] = useState(initial)
    caps.speed = () => sp
    return <SpeedFader client={client} view={cur} speed={sp} setSpeed={setSp} />
  }
  const out = render(<Host />)
  const fader = out.container.querySelector('#fader') as HTMLElement
  // 1000 px tall, 972 px of travel from y 986 (0) up to y 14 (200)
  fader.getBoundingClientRect = () => ({ top: 0, bottom: 1000, height: 1000, left: 0, right: 72, width: 72, x: 0, y: 0, toJSON: () => ({}) })
  Object.defineProperty(fader, 'offsetHeight', { value: 1000 })
  const y = (pct: number) => 986 - (pct / 100) * 972
  const cap = () => out.container.querySelector('#cap') as HTMLElement
  const readout = () => out.container.querySelector('#spdV') as HTMLElement
  return { send, fader, y, cap, readout, speed: () => caps.speed(), again: (n: ReplayView) => { cur = n; out.rerender(<Host />) } }
}
const press = (el: HTMLElement, y: number, init: object = {}) => fireEvent.pointerDown(el, { clientY: y, button: 0, pointerId: 1, ...init })
const moveTo = (el: HTMLElement, y: number, init: object = {}) => fireEvent.pointerMove(el, { clientY: y, pointerId: 1, ...init })
const release = (el: HTMLElement, y: number, init: object = {}) => fireEvent.pointerUp(el, { clientY: y, pointerId: 1, ...init })

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  resetOverlays()
  vi.useRealTimers()
})

describe('SpeedFader', () => {
  it('cannot be dragged above 200 %, and draws its top with the readout 400% while the speed is 4x', () => {
    const m = mount(PLAYING(1))
    press(m.fader, m.y(100))
    moveTo(m.fader, m.y(500)) // far above the travel
    expect(m.readout().textContent).toBe('200%')
    release(m.fader, m.y(500))
    expect(m.send).toHaveBeenCalledTimes(1)
    expect(m.send).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'ramp', to: 2 }))
    expect(m.speed()).toBe(2)
    const capAt200 = m.cap().style.top
    cleanup()
    const t = mount(PLAYING(4), 4) // set by L L L
    expect(t.readout().textContent).toBe('400%')
    expect(t.cap().style.top).toBe(capAt200)
    expect(t.fader.querySelector<HTMLElement>('#fil')!.style.height).toBe('100%')
    expect(t.send).not.toHaveBeenCalled()
  })
  it('shows the labels, ticks and no Ramp button', () => {
    const m = mount(LIVE())
    expect(screen.getByText('0%')).toBeTruthy()
    expect(['25', '50', '100', '200'].every((t) => screen.getByText(t))).toBe(true)
    expect(screen.queryByText(/ramp/i)).toBeNull()
    expect(m.fader.title).toContain('Hold Shift for any speed.')
    expect(m.fader.querySelector('.fast')!.getAttribute('title')).toBe('Faster than real time')
    expect(m.fader.querySelector('.tk.on')!.getAttribute('data-d')).toBe('100')
  })

  it('sends one ramp on release only, 100 to 50 in 510 ms, with a pulse on catching', () => {
    const m = mount(PLAYING(1))
    press(m.fader, m.y(80))
    moveTo(m.fader, m.y(41)) // within 4 of 50 -> catches
    expect(m.cap().className).toContain('pulse')
    expect(m.readout().textContent).toBe('50%')
    expect(m.readout().className).toContain('drag')
    expect(m.send).not.toHaveBeenCalled()
    release(m.fader, m.y(41))
    expect(m.send).toHaveBeenCalledTimes(1)
    expect(m.send).toHaveBeenCalledWith({ cmd: 'ramp', to: 0.5, duration_ms: 510 })
    expect(m.speed()).toBe(0.5)
  })

  it('holds a step against a shaky hand, then leaves past 7', () => {
    const m = mount(PLAYING(1))
    press(m.fader, m.y(80))
    moveTo(m.fader, m.y(86))
    expect(m.readout().textContent).toBe('100%')
    moveTo(m.fader, m.y(88))
    expect(m.readout().textContent).toBe(String(Math.round(p2s(88))) + '%')
  })

  it('lands on the nearest step on release, and keeps the value with Shift', () => {
    const m = mount(PLAYING(1))
    press(m.fader, m.y(30))
    moveTo(m.fader, m.y(30))
    release(m.fader, m.y(30))
    expect(m.send).toHaveBeenLastCalledWith({ cmd: 'ramp', to: 0.25, duration_ms: 600 })
    m.send.mockClear()
    press(m.fader, m.y(s2p(70)), { shiftKey: true })
    moveTo(m.fader, m.y(s2p(70)), { shiftKey: true })
    release(m.fader, m.y(s2p(70)), { shiftKey: true })
    expect(m.send).toHaveBeenCalledWith({ cmd: 'ramp', to: 0.7, duration_ms: rampMs(100, 70) })
    expect(m.speed()).toBe(0.7)
  })

  it('sends nothing when from equals to, and a ramp to 0 while playing', () => {
    const m = mount(PAUSED(), 0.5)
    press(m.fader, m.y(0))
    release(m.fader, m.y(0))
    expect(m.send).not.toHaveBeenCalled()
    cleanup()
    const p = mount(PLAYING(1))
    press(p.fader, m.y(0))
    release(p.fader, m.y(0))
    expect(p.send).toHaveBeenCalledWith({ cmd: 'ramp', to: 0, duration_ms: 600 })
    expect(p.speed()).toBe(0)
  })

  it('at live: 200 gives the toast and the cap goes back to 100; 50 ramps from 100', () => {
    const m = mount(LIVE())
    press(m.fader, m.y(100))
    release(m.fader, m.y(100))
    expect(m.send).not.toHaveBeenCalled()
    expect(getOverlayState().toast.text).toBe(LIVE_FASTER_TOAST)
    expect(m.speed()).toBe(1)
    press(m.fader, m.y(40))
    release(m.fader, m.y(40))
    expect(m.send).toHaveBeenCalledWith({ cmd: 'ramp', to: 0.5, duration_ms: 510 })
  })

  it('pointercancel puts the cap back to the real speed without a ramp', () => {
    const m = mount(PLAYING(1))
    press(m.fader, m.y(40))
    fireEvent.pointerCancel(m.fader, { pointerId: 1 })
    expect(m.send).not.toHaveBeenCalled()
    expect(m.speed()).toBe(1)
    expect(m.readout().textContent).toBe('100%')
  })

  it('moves the fill along an in-progress ramp', () => {
    const raf: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => raf.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    try {
      let t = 1000
      vi.spyOn(performance, 'now').mockImplementation(() => t)
      const m = mount(makeView({ motion: { live: false, speed: 1, ramp: { from: 1, to: 0, durationMs: 1000, remainingMs: 1000 }, ramping: true } }))
      const fill = () => parseFloat((m.fader.querySelector('#fil') as HTMLElement).style.height)
      const frame = () => act(() => raf.splice(0).forEach((cb) => cb(t)))
      frame()
      const start = fill()
      expect(start).toBeCloseTo(80, 0)
      t = 1500
      frame()
      expect(fill()).toBeCloseTo(40, 0) // half way: 50%
      t = 2000
      frame()
      expect(fill()).toBeCloseTo(0, 0)
      expect(m.readout().textContent).toBe('0%')
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })
  it('reads out 0%, 100%, amber over 100, and a left arrow backwards', () => {
    const m = mount(PAUSED())
    expect(m.readout().textContent).toBe('0%')
    expect((m.fader.querySelector('#fil') as HTMLElement).style.height).toBe('0%')
    m.again(LIVE())
    expect(m.readout().textContent).toBe('100%')
    m.again(PLAYING(2))
    expect(m.readout().textContent).toBe('200%')
    expect(m.readout().className).toContain('fastv')
    expect(m.fader.querySelector('#fil')!.className).toContain('over')
    m.again(PLAYING(-1))
    expect(m.readout().textContent).toBe('◀ 100%')
  })
})

/** The page's pieces together: one shared set speed. */
function Page({ client, view }: { client: ReplayV3ClientLike; view: ReplayView }) {
  const { speed, setSpeed } = useSetSpeed(view.motion.live)
  return (
    <>
      <SpeedFader client={client} view={view} speed={speed} setSpeed={setSpeed} />
      <Viewer client={client} view={view} programUrl={null} angle="Camera 2" resumeSpeed={speed} setResumeSpeed={setSpeed} />
      <span data-testid="cap">{speed}</span>
    </>
  )
}
type ReplayV3ClientLike = Parameters<typeof Transport>[0]['client']

describe('the fader with Play, J / L and live', () => {
  const key = (k: string) => fireEvent.keyDown(document.body, { key: k })
  function page(v: ReplayView) {
    const { client, send } = fakeReplayClient(v)
    const out = render(<Page client={client} view={v} />)
    return { send, again: (n: ReplayView) => out.rerender(<Page client={client} view={n} />), cap: () => screen.getByTestId('cap').textContent }
  }
  it('the angle text follows the fader while paused, and Play then plays at 1x and moves the cap back to 100', () => {
    const p = page(PAUSED())
    const fader = document.querySelector('#fader') as HTMLElement
    fader.getBoundingClientRect = () => ({ top: 0, bottom: 1000, height: 1000, left: 0, right: 72, width: 72, x: 0, y: 0, toJSON: () => ({}) })
    Object.defineProperty(fader, 'offsetHeight', { value: 1000 })
    press(fader, 986 - 0.4 * 972)
    release(fader, 986 - 0.4 * 972)
    expect(screen.getByText('Angle: Camera 2 – 0.50x')).toBeTruthy()
    p.send.mockClear()
    fireEvent.click(screen.getByLabelText('Play'))
    expect(p.send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
    expect(p.cap()).toBe('1')
  })
  it('Play with the fader at 0 moves the cap to 100 and plays at 1', () => {
    const p = page(PAUSED())
    const fader = document.querySelector('#fader') as HTMLElement
    fader.getBoundingClientRect = () => ({ top: 0, bottom: 1000, height: 1000, left: 0, right: 72, width: 72, x: 0, y: 0, toJSON: () => ({}) })
    Object.defineProperty(fader, 'offsetHeight', { value: 1000 })
    press(fader, 990)
    release(fader, 990)
    expect(p.cap()).toBe('0')
    fireEvent.click(screen.getByLabelText('Play'))
    expect(p.send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
    expect(p.cap()).toBe('1')
    expect(p.send).not.toHaveBeenCalledWith(expect.objectContaining({ cmd: 'ramp' }))
  })
  it('L moves the cap with no ramp; Back to live and an automatic go-live put it back to 100', () => {
    const p = page(PLAYING(1))
    act(() => key('l'))
    expect(p.cap()).toBe('2')
    expect(p.send).toHaveBeenCalledWith({ cmd: 'speed', speed: 2 })
    expect(p.send).not.toHaveBeenCalledWith(expect.objectContaining({ cmd: 'ramp' }))
    fireEvent.click(screen.getByText('Back to live'))
    expect(p.cap()).toBe('1')
    act(() => key('l'))
    expect(p.cap()).toBe('2')
    p.again(LIVE()) // Strom goes live by itself
    expect(p.cap()).toBe('1')
  })
})
