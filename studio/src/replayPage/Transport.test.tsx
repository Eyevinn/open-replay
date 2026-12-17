import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { setScrubbing } from './position'
import { SLOW_HOLD_MS, Transport } from './Transport'
import { fakeReplayClient, makeView } from './testView'
import type { ReplayView } from '../lib/replayV3/types'

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * (SEC / 1000n)).toString()
const inst = (s: number) => ({ t: ns(s), utc: null })

/** An hour recorded: the live point is at 3600 s (the edge is 1.5 s further), frames are 40 ms. */
function viewAt(playheadS: number, live: boolean | null, speed: number | null): ReplayView {
  const v = makeView({ motion: { live, speed, cursor: { at: inst(playheadS), frame: null } } })
  return {
    ...v,
    range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null },
    liveMargin: { ms: 1500, source: 'set' },
    grid: { outputFrameNs: 40_000_000, sourceFrameNs: null },
  }
}
const LIVE = () => viewAt(3600, true, 1)
const PAUSED = (s = 1000) => viewAt(s, false, 0)
const PLAYING = (s = 1000, sp = 1) => viewAt(s, false, sp)

function setup(v: ReplayView, resumeSpeed = 1) {
  const { client, send } = fakeReplayClient(v)
  let current = v
  const Host = () => {
    const [sp, setSp] = useState(resumeSpeed)
    return (
      <>
        <Transport client={client} view={current} resumeSpeed={sp} setResumeSpeed={setSp} />
        <output data-testid="set-speed">{sp}</output>
      </>
    )
  }
  const out = render(<Host />)
  const again = (next: ReplayView) => {
    current = next
    out.rerender(<Host />)
  }
  return { send, again }
}
const down = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) => fireEvent.keyDown(target, { key, ...init })
const up = (key: string, target: Element = document.body) => fireEvent.keyUp(target, { key })
const setSpeedNow = () => screen.getByTestId('set-speed').textContent
const toastText = () => getOverlayState().toast.text

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  setScrubbing(false)
  vi.useRealTimers()
})

describe('buttons', () => {
  it('jumps back with seek rel_ms and does not change play or pause', () => {
    const { send } = setup(PLAYING())
    fireEvent.click(screen.getByText('-10 s'))
    fireEvent.click(screen.getByText('-1 s'))
    expect(send.mock.calls).toEqual([[{ cmd: 'seek', to: { rel_ms: -10000 } }], [{ cmd: 'seek', to: { rel_ms: -1000 } }]])
  })
  it('stops at the start of the recording', () => {
    const { send } = setup(PAUSED(4))
    fireEvent.click(screen.getByText('-10 s'))
    expect(send).toHaveBeenCalledWith({ cmd: 'seek', to: { rel_ms: -4000 } })
  })
  it('from live, backwards pauses first', () => {
    const { send } = setup(LIVE())
    fireEvent.click(screen.getByText('-10 s'))
    expect(send.mock.calls).toEqual([[{ cmd: 'pause' }], [{ cmd: 'seek', to: { rel_ms: -10000 } }]])
  })
  it('forward seeks rel_ms, and goes live within 0.05 s of the live point', async () => {
    const a = setup(PAUSED(1000))
    fireEvent.click(screen.getByText('+10 s'))
    expect(a.send).toHaveBeenCalledWith({ cmd: 'seek', to: { rel_ms: 10000 } })
    cleanup()
    const b = setup(PAUSED(3590.04))
    fireEvent.click(screen.getByText('+10 s'))
    await act(async () => {})
    expect(b.send.mock.calls).toEqual([[{ cmd: 'unfollow' }], [{ cmd: 'live' }]])
    cleanup()
    const c = setup(PAUSED(3599.96))
    fireEvent.click(screen.getByText('+1 s'))
    await act(async () => {})
    expect(c.send.mock.calls).toEqual([[{ cmd: 'unfollow' }], [{ cmd: 'live' }]])
  })
  it('+1 s and +10 s at live do nothing', () => {
    const { send } = setup(LIVE())
    fireEvent.click(screen.getByText('+1 s'))
    fireEvent.click(screen.getByText('+10 s'))
    expect(send).not.toHaveBeenCalled()
  })
  it('Back to live is disabled at live and sends live with the margin otherwise', async () => {
    const a = setup(LIVE())
    expect((screen.getByText('Back to live') as HTMLButtonElement).disabled).toBe(true)
    cleanup()
    const b = setup(PAUSED())
    fireEvent.click(screen.getByText('Back to live'))
    await act(async () => {})
    // A group that follows its clip player refuses `live`: it lets go first.
    expect(b.send.mock.calls).toEqual([[{ cmd: 'unfollow' }], [{ cmd: 'live' }]])
    expect(a.send).not.toHaveBeenCalled()
  })
  it('Back to live carries the behind class only while behind live', () => {
    const a = setup(LIVE())
    expect(screen.getByText('Back to live').classList.contains('behind')).toBe(false)
    a.again(PAUSED())
    expect(screen.getByText('Back to live').classList.contains('behind')).toBe(true)
    a.again(LIVE())
    expect(screen.getByText('Back to live').classList.contains('behind')).toBe(false)
  })
  it('play shows the pause icon while playing or live, the play icon while paused', () => {
    setup(LIVE())
    expect(document.querySelector('#playBtn [data-icon]')!.getAttribute('data-icon')).toBe('pause')
    cleanup()
    setup(PLAYING())
    expect(document.querySelector('#playBtn [data-icon]')!.getAttribute('data-icon')).toBe('pause')
    cleanup()
    setup(PAUSED())
    expect(document.querySelector('#playBtn [data-icon]')!.getAttribute('data-icon')).toBe('play')
  })
  it('play pauses at live or while playing, and plays at 1x while paused, whatever the set speed was', () => {
    const a = setup(LIVE())
    fireEvent.click(screen.getByTitle('Play / pause (Space)'))
    expect(a.send.mock.calls).toEqual([[{ cmd: 'pause' }]])
    cleanup()
    const b = setup(PAUSED(), 1)
    fireEvent.click(screen.getByTitle('Play / pause (Space)'))
    expect(b.send.mock.calls).toEqual([[{ cmd: 'play', speed: 1 }]])
    cleanup()
    const c = setup(PAUSED(), 0) // a fader at 0 plays at 100 %
    fireEvent.click(screen.getByTitle('Play / pause (Space)'))
    expect(c.send.mock.calls).toEqual([[{ cmd: 'play', speed: 1 }]])
    cleanup()
    const d = setup(PAUSED(), 0.4) // a speed set with the fader is dropped too
    fireEvent.click(screen.getByTitle('Play / pause (Space)'))
    expect(d.send.mock.calls).toEqual([[{ cmd: 'play', speed: 1 }]])
    expect(setSpeedNow()).toBe('1')
  })
  it('sends no transport command while a timeline drag is in progress', () => {
    const { send } = setup(PAUSED())
    setScrubbing(true)
    fireEvent.click(screen.getByText('-1 s'))
    down('ArrowLeft')
    expect(send).not.toHaveBeenCalled()
  })
})

describe('keys', () => {
  it('Space toggles play and pause, and cancels the default; it does not ignore auto-repeat', () => {
    const { send, again } = setup(PAUSED())
    const ev = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    document.body.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    again(PLAYING())
    down(' ', { repeat: true })
    expect(send.mock.calls).toEqual([[{ cmd: 'play', speed: 1 }], [{ cmd: 'pause' }]])
  })
  it('Shift+Space and N go back to live', async () => {
    const { send } = setup(PAUSED())
    down(' ', { shiftKey: true })
    down('n')
    await act(async () => {})
    expect(send.mock.calls).toEqual([[{ cmd: 'unfollow' }], [{ cmd: 'unfollow' }], [{ cmd: 'live' }], [{ cmd: 'live' }]])
  })
  it('live waits for unfollow to be answered, so the REST fallback cannot reorder them', async () => {
    const { send } = setup(PAUSED())
    let answer: () => void = () => {}
    send.mockImplementationOnce(() => new Promise<void>((_, reject) => { answer = () => reject(new Error('not following')) }))
    fireEvent.click(screen.getByText('Back to live'))
    await act(async () => {})
    expect(send.mock.calls).toEqual([[{ cmd: 'unfollow' }]])
    await act(async () => answer())
    expect(send.mock.calls).toEqual([[{ cmd: 'unfollow' }], [{ cmd: 'live' }]])
  })
  it('L L L steps 1x, 2x, 4x and a fourth L stays at 4x', () => {
    const { send, again } = setup(PAUSED())
    const press = (sp: number | null, want: number) => {
      if (sp !== null) again(PLAYING(1000, sp))
      down('l')
      expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: want })
      expect(toastText()).toBe(`▶ ${want}x`)
      up('l')
    }
    press(null, 1)
    press(1, 2)
    press(2, 4)
    expect(setSpeedNow()).toBe('4')
    press(4, 4)
  })
  it('L at live says Already live and sends nothing', () => {
    const { send } = setup(LIVE())
    down('l')
    expect(toastText()).toBe('Already live')
    expect(send).not.toHaveBeenCalled()
  })
  it('J J J steps -1x, -2x, -4x and stays; also from live', () => {
    const { send, again } = setup(LIVE())
    const press = (sp: number | null, want: number) => {
      if (sp !== null) again(PLAYING(1000, sp))
      down('j')
      expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: want })
      expect(toastText()).toBe(`◀ ${Math.abs(want)}x`)
      up('j')
    }
    press(null, -1)
    press(-1, -2)
    press(-2, -4)
    press(-4, -4)
  })
  it('the other key while shuttling restarts at 1x in its direction', () => {
    const { send, again } = setup(PLAYING(1000, -2))
    down('l')
    expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: 1 })
    expect(toastText()).toBe('▶ 1x')
    up('l')
    again(PLAYING(1000, 4))
    down('j')
    expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: -1 })
  })
  it('L L, pause, Space plays forward at 1x and the set speed is 1', () => {
    const { send, again } = setup(PAUSED())
    down('l')
    up('l')
    again(PLAYING(1000, 1))
    down('l')
    up('l')
    expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: 2 })
    expect(setSpeedNow()).toBe('2')
    again(PAUSED())
    down(' ')
    expect(send).toHaveBeenLastCalledWith({ cmd: 'play', speed: 1 })
    expect(setSpeedNow()).toBe('1')
  })
  it('J, pause, Space plays forward at 1x, not backwards, and the set speed is 1', () => {
    const { send, again } = setup(PAUSED())
    down('j')
    up('j')
    expect(setSpeedNow()).toBe('-1')
    again(PAUSED())
    down(' ')
    expect(send).toHaveBeenLastCalledWith({ cmd: 'play', speed: 1 })
    expect(setSpeedNow()).toBe('1')
  })
  it('K+J held into slow motion then released, Space plays at 1x and the set speed is 1', () => {
    const { send } = setup(PAUSED())
    down('k')
    down('j')
    act(() => void vi.advanceTimersByTime(SLOW_HOLD_MS))
    expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: -0.25 })
    expect(setSpeedNow()).toBe('-0.25')
    up('j')
    up('k')
    down(' ')
    expect(send).toHaveBeenLastCalledWith({ cmd: 'play', speed: 1 })
    expect(setSpeedNow()).toBe('1')
  })
  it('K pauses, also from live', () => {
    const { send } = setup(LIVE())
    down('k')
    expect(send.mock.calls).toEqual([[{ cmd: 'pause' }]])
  })
  it('ignores auto-repeat for J, K and L', () => {
    const { send } = setup(PAUSED())
    down('j')
    down('j', { repeat: true })
    down('l', { repeat: true })
    expect(send.mock.calls).toEqual([[{ cmd: 'speed', speed: -1 }]])
    send.mockClear()
    up('j')
    down('k')
    down('k', { repeat: true })
    expect(send.mock.calls).toEqual([[{ cmd: 'pause' }]])
  })
  it('K and a tap of L or J steps one frame, paused, and pauses on release', () => {
    const { send } = setup(PAUSED())
    down('k')
    send.mockClear()
    down('l')
    up('l')
    down('j')
    up('j')
    expect(send.mock.calls).toEqual([[{ cmd: 'jog', frames: 1 }], [{ cmd: 'pause' }], [{ cmd: 'jog', frames: -1 }], [{ cmd: 'pause' }]])
    act(() => void vi.advanceTimersByTime(1000))
    expect(send).toHaveBeenCalledTimes(4) // the tap cancelled the slow-motion timer
  })
  it('K and a held L plays at 25 % after 0.3 s, J backwards, and pauses on release', () => {
    const { send } = setup(PAUSED())
    down('k')
    send.mockClear()
    down('l')
    act(() => void vi.advanceTimersByTime(SLOW_HOLD_MS - 1))
    expect(send.mock.calls).toEqual([[{ cmd: 'jog', frames: 1 }]])
    act(() => void vi.advanceTimersByTime(1))
    expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: 0.25 })
    up('l')
    expect(send).toHaveBeenLastCalledWith({ cmd: 'pause' })
    up('k')
    send.mockClear()
    down('k')
    down('j')
    act(() => void vi.advanceTimersByTime(SLOW_HOLD_MS))
    expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: -0.25 })
  })
  it('letting go of K cancels the 0.3 s wait', () => {
    const { send } = setup(PAUSED())
    down('k')
    down('l')
    up('k')
    send.mockClear()
    act(() => void vi.advanceTimersByTime(1000))
    expect(send).not.toHaveBeenCalled()
  })
  it('a blur counts as a release of every held key', () => {
    const { send } = setup(PAUSED())
    down('k')
    down('l')
    send.mockClear()
    fireEvent.blur(window)
    expect(send.mock.calls).toEqual([[{ cmd: 'pause' }]])
    act(() => void vi.advanceTimersByTime(1000))
    expect(send).toHaveBeenCalledTimes(1)
    down('l') // K is no longer held: a plain L
    expect(send).toHaveBeenLastCalledWith({ cmd: 'speed', speed: 1 })
  })
  it('arrows jog one frame when paused or live, and seek one frame while playing', () => {
    const a = setup(PAUSED())
    down('ArrowLeft')
    down('ArrowRight')
    expect(a.send.mock.calls).toEqual([[{ cmd: 'jog', frames: -1 }], [{ cmd: 'jog', frames: 1 }]])
    cleanup()
    const b = setup(PLAYING())
    down('ArrowLeft')
    down('ArrowRight')
    expect(b.send.mock.calls).toEqual([[{ cmd: 'seek', to: { rel_ms: -40 } }], [{ cmd: 'seek', to: { rel_ms: 40 } }]])
    cleanup()
    const c = setup(LIVE())
    down('ArrowLeft')
    down('ArrowRight')
    expect(c.send.mock.calls).toEqual([[{ cmd: 'jog', frames: -1 }]])
  })
  it('Shift+arrows jump 10 s like the buttons', () => {
    const { send } = setup(PAUSED())
    down('ArrowLeft', { shiftKey: true })
    down('ArrowRight', { shiftKey: true })
    expect(send.mock.calls).toEqual([[{ cmd: 'seek', to: { rel_ms: -10000 } }], [{ cmd: 'seek', to: { rel_ms: 10000 } }]])
  })
  it('leaves the arrows to a focused range slider', () => {
    const { send } = setup(PAUSED())
    const slider = document.createElement('input')
    slider.type = 'range'
    document.body.append(slider)
    const ev = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
    slider.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(send).not.toHaveBeenCalled()
    slider.remove()
  })
  it('does nothing while typing in a text field, or with Ctrl, Meta or Alt held', () => {
    const { send } = setup(PAUSED())
    const input = document.createElement('input')
    document.body.append(input)
    for (const key of [' ', 'j', 'k', 'l', 'n', 'ArrowLeft']) down(key, {}, input)
    down(' ', { ctrlKey: true })
    down('j', { metaKey: true })
    down('l', { altKey: true })
    expect(send).not.toHaveBeenCalled()
    input.remove()
  })
})

// #83 put Take right of Mark Out; ADR-0019 keeps it in the top-right controls row instead (Viewer.test.tsx), so the
// transport row has none.
describe('Take is not in the transport row (ADR-0019 over #83)', () => {
  it('draws no Take button after Mark Out', () => {
    const { client } = fakeReplayClient(LIVE())
    const clipping = { inT: null, markIn: vi.fn(), markOut: vi.fn(), leave: vi.fn() } as unknown as NonNullable<React.ComponentProps<typeof Transport>['clipping']>
    const { container } = render(<Transport client={client} view={LIVE()} resumeSpeed={1} setResumeSpeed={() => {}} clipping={clipping} />)
    expect(screen.queryByRole('button', { name: 'Take' })).toBeNull()
    expect(container.querySelector('.rp-transport')?.lastElementChild?.id).toBe('markOut')
  })
})

describe('spaceTo: the one-shot Space that rolls another screen (#194)', () => {
  const mount = () => {
    const { client, send } = fakeReplayClient(PAUSED())
    const other = fakeReplayClient(PAUSED())
    const setSpeed = vi.fn()
    const done = vi.fn()
    render(<Transport client={client} view={PAUSED()} resumeSpeed={1} setResumeSpeed={() => {}} spaceTo={{ client: other.client, speed: 0.5, setSpeed, done }} />)
    return { send, other: other.send, setSpeed, done }
  }

  it('Space plays the other screen at the given speed, sets its fader, ends the one-shot and sends nothing to the driven client', () => {
    const m = mount()
    down(' ')
    expect(m.other).toHaveBeenCalledWith({ cmd: 'play', speed: 0.5 })
    expect(m.setSpeed).toHaveBeenCalledWith(0.5)
    expect(m.done).toHaveBeenCalledTimes(1)
    expect(m.send).not.toHaveBeenCalled()
  })

  it('Shift+Space and the Play / pause button are not overridden', () => {
    const m = mount()
    down(' ', { shiftKey: true })
    fireEvent.click(document.querySelector('#playBtn')!)
    expect(m.other).not.toHaveBeenCalled()
    expect(m.done).not.toHaveBeenCalled()
    expect(m.send).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'play' }))
  })

  it('a key repeat does nothing', () => {
    const m = mount()
    down(' ', { repeat: true })
    expect(m.other).not.toHaveBeenCalled()
    expect(m.send).not.toHaveBeenCalled()
  })
})
