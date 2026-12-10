import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Timeline } from './Timeline'
import { fakeReplayClient, makeView } from './testView'
import type { ReplayView } from '../lib/replayV3/types'

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n // the start of the recording, as ns
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * (SEC / 1000n)).toString()
const utc = (s: number) => new Date(Date.parse('2026-01-01T12:00:00.000Z') + s * 1000).toISOString()
const inst = (s: number) => ({ t: ns(s), utc: utc(s) })

/** An hour recorded; the live edge 1.5 s past the live point. */
function viewAt(playheadS: number, live: boolean | null = true): ReplayView {
  const v = makeView({ motion: { live, cursor: { at: inst(playheadS), frame: { utc: utc(playheadS), frameInSecond: 0 } } } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}

function setup(v: ReplayView) {
  const { client, send } = fakeReplayClient(v)
  const out = render(<Timeline client={client} view={v} />)
  const bar = document.getElementById('bar')!
  bar.getBoundingClientRect = () => ({ left: 100, width: 400, right: 500, top: 0, bottom: 18, height: 18, x: 100, y: 0, toJSON() {} })
  bar.setPointerCapture = vi.fn()
  return { ...out, send, bar }
}

let frames: FrameRequestCallback[]
beforeEach(() => {
  localStorage.clear()
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = () => {}
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
const flush = () => act(() => frames.splice(0).forEach((f) => f(0)))
const pt = (clientX: number, button = 0) => ({ clientX, button, pointerId: 1 })

describe('the times and the look', () => {
  it('shows --:--:-- before the first state', () => {
    setup(makeView())
    expect(document.getElementById('barL')!.textContent).toBe('--:--:--')
    expect(document.getElementById('barR')!.textContent).toBe('--:--:--')
  })
  it('at live: 10 min window, end is the live time, knob and fill at the right end, teal', () => {
    const { bar } = setup(viewAt(3600))
    expect(document.getElementById('barR')!.textContent).toBe('13:00:00')
    expect(document.getElementById('barL')!.textContent).toBe('12:50:00')
    expect(bar.querySelector<HTMLElement>('.head')!.style.left).toBe('100%')
    expect(bar.querySelector<HTMLElement>('.fill')!.style.width).toBe('100%')
    expect(bar.classList.contains('off')).toBe(false)
  })
  it('off live: the bar has the off class', () => {
    expect(setup(viewAt(3000, false)).bar.classList.contains('off')).toBe(true)
  })
  it('is teal until Strom says whether it is live', () => {
    expect(setup(viewAt(3600, null)).bar.classList.contains('off')).toBe(false)
  })
  it('keeps the knob where it was let go until the cursor moves', () => {
    const v = viewAt(3600) // window 3000..3600 s, bar x 100..500
    const { bar, rerender, send } = setup(v)
    fireEvent.pointerDown(bar, pt(300))
    fireEvent.pointerUp(bar, pt(300))
    expect(bar.querySelector<HTMLElement>('.head')!.style.left).toBe('50%') // no snap-back to the old cursor
    expect(send).toHaveBeenCalled()
    const next = viewAt(3300, false)
    rerender(<Timeline client={fakeReplayClient(next).client} view={next} />)
    expect(bar.querySelector<HTMLElement>('.head')!.style.left).toBe('50%')
  })
  it('follows the playhead back past the left part: end earlier than live, knob 10 % in', () => {
    const { bar } = setup(viewAt(1800, false))
    expect(document.getElementById('barL')!.textContent).toBe('12:29:00')
    expect(document.getElementById('barR')!.textContent).toBe('12:39:00')
    expect(bar.querySelector<HTMLElement>('.head')!.style.left).toBe('10%')
  })
})

describe('scrubbing', () => {
  it('press seeks paused, moves seek once per frame, release sends the last position; the knob follows at once', () => {
    const { bar, send } = setup(viewAt(3600)) // window 3000..3600 s, bar x 100..500
    fireEvent.pointerDown(bar, pt(300))
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenLastCalledWith({ cmd: 'seek', to: { t: ns(3300) }, speed: 0 })
    expect(bar.setPointerCapture).toHaveBeenCalledWith(1)
    expect(bar.querySelector<HTMLElement>('.head')!.style.left).toBe('50%')

    fireEvent.pointerMove(bar, pt(200))
    fireEvent.pointerMove(bar, pt(400)) // same frame: the later one wins
    expect(send).toHaveBeenCalledTimes(1)
    expect(bar.querySelector<HTMLElement>('.head')!.style.left).toBe('75%')
    flush()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith({ cmd: 'seek', to: { t: ns(3450) } })

    fireEvent.pointerMove(bar, pt(500))
    fireEvent.pointerUp(bar, pt(500))
    expect(send).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenLastCalledWith({ cmd: 'seek', to: { t: ns(3600) } })
    flush() // the cancelled frame sends nothing more
    expect(send).toHaveBeenCalledTimes(3)
  })
  it('clamps to the ends of the bar', () => {
    const { bar, send } = setup(viewAt(3600))
    fireEvent.pointerDown(bar, pt(0))
    expect(send).toHaveBeenLastCalledWith({ cmd: 'seek', to: { t: ns(3000) }, speed: 0 })
  })
  it('ignores the right button, and moves without a press', () => {
    const { bar, send } = setup(viewAt(3600))
    fireEvent.pointerDown(bar, pt(300, 2))
    fireEvent.pointerMove(bar, pt(350))
    flush()
    fireEvent.pointerUp(bar, pt(350))
    expect(send).not.toHaveBeenCalled()
  })
  it('sends the last position on release even with no frame in between', () => {
    const { bar, send } = setup(viewAt(3600))
    fireEvent.pointerDown(bar, pt(300))
    fireEvent.pointerUp(bar, pt(300))
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith({ cmd: 'seek', to: { t: ns(3300) } })
  })
})

describe('the window menu', () => {
  it('lists the four choices, defaults to 10 min', () => {
    setup(viewAt(3600))
    const sel = screen.getByTitle('How much time the timeline shows') as HTMLSelectElement
    expect([...sel.options].map((o) => o.text)).toEqual(['2 min', '10 min', '30 min', 'All'])
    expect(sel.value).toBe('600')
  })
  it('applies at once, is kept in localStorage and is read back', () => {
    const { unmount } = setup(viewAt(3600))
    fireEvent.change(screen.getByTitle('How much time the timeline shows'), { target: { value: '120' } })
    expect(document.getElementById('barL')!.textContent).toBe('12:58:00')
    expect(localStorage.getItem('open-replay.replay.timelineWindow')).toBe('120')
    unmount()
    setup(viewAt(3600))
    expect((screen.getByTitle('How much time the timeline shows') as HTMLSelectElement).value).toBe('120')
  })
  it('All shows from the start of the recording', () => {
    setup(viewAt(3600))
    fireEvent.change(screen.getByTitle('How much time the timeline shows'), { target: { value: '0' } })
    expect(document.getElementById('barL')!.textContent).toBe('12:00:00')
  })
  it('ignores an unknown saved value', () => {
    localStorage.setItem('open-replay.replay.timelineWindow', '77')
    setup(viewAt(3600))
    expect((screen.getByTitle('How much time the timeline shows') as HTMLSelectElement).value).toBe('600')
  })
  it('focus leaves the menu after a pick', () => {
    setup(viewAt(3600))
    const sel = screen.getByTitle('How much time the timeline shows') as HTMLSelectElement
    sel.focus()
    expect(document.activeElement).toBe(sel)
    fireEvent.change(sel, { target: { value: '1800' } })
    expect(document.activeElement).not.toBe(sel)
  })
})

describe('the playhead time field (#88)', () => {
  const field = () => document.getElementById('barT') as HTMLInputElement
  const type = (digits: string) => {
    act(() => field().focus())
    fireEvent.change(field(), { target: { value: digits } })
  }
  const shown = () => document.querySelector('.tj-text')!.textContent
  const sends = (send: ReturnType<typeof vi.fn>) => send.mock.calls.map((c) => c[0])

  it('shows the playhead as HH:MM:SS:FF and the window start as a small label', () => {
    setup(viewAt(3600))
    expect(shown()).toBe('13:00:00:00')
    expect(document.getElementById('barL')!.textContent).toBe('12:50:00')
  })
  it('typing 1235 shows 12:35 and a grey :00; Enter seeks to 12:35:00 paused', () => {
    const { send } = setup(viewAt(3600))
    type('1235')
    expect(document.querySelector('.tj .typed')!.textContent).toBe('12:35')
    expect(document.querySelector('.tj .rest')!.textContent).toBe(':00')
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(sends(send)).toEqual([{ cmd: 'seek', to: { t: ns(2100) }, speed: 0 }])
  })
  it('with seconds, 124510 jumps to the first frame of that second, paused', () => {
    const { send } = setup(viewAt(3600))
    type('124510') // 2710 s after the start
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(sends(send)).toEqual([{ cmd: 'seek', to: { t: ns(2710) }, speed: 0 }])
    expect(document.querySelector('.tj.editing')).toBeNull()
  })
  it('hours and minutes only mean zero seconds', () => {
    const { send } = setup(viewAt(3600))
    type('1245')
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(sends(send)).toEqual([{ cmd: 'seek', to: { t: ns(2700) }, speed: 0 }])
  })
  it('Esc and clicking outside cancel and send nothing', () => {
    const { send } = setup(viewAt(3600))
    type('1245')
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(document.querySelector('.tj.editing')).toBeNull()
    expect(shown()).toBe('13:00:00:00')
    type('1245')
    fireEvent.blur(field())
    expect(document.querySelector('.tj.editing')).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })
  it('a time before the start or after live sends nothing and shows Not recorded in edit mode', () => {
    const { send } = setup(viewAt(3600))
    type('1159') // before the start at 12:00:00
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(screen.getByText('Not recorded')).toBeTruthy()
    expect(document.querySelector('.tj.bad.editing')).not.toBeNull()
    type('1330') // after the live point at 13:00:00
    expect(screen.queryByText('Not recorded')).toBeNull() // typing clears it
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(screen.getByText('Not recorded')).toBeTruthy()
    expect(send).not.toHaveBeenCalled()
  })
  it('an impossible time shows the same error', () => {
    const { send } = setup(viewAt(3600))
    type('1275')
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(screen.getByText('Not recorded')).toBeTruthy()
    expect(send).not.toHaveBeenCalled()
  })
  it('takes digits only', () => {
    setup(viewAt(3600))
    type('12:4x5')
    expect(document.querySelector('.tj .typed')!.textContent).toBe('12:45')
  })
})
