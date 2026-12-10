import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ask } from './overlays'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { Viewer, type ViewerProps } from './Viewer'
import type { ReplayView } from '../lib/replayV3/types'
import { fakeReplayClient, makeView } from './testView'

vi.mock('../components/WhepVideo', () => ({
  WhepVideo: (p: { url: string | null; muted?: boolean; volume?: number }) => (
    <div data-testid="whep" data-url={p.url ?? ''} data-muted={String(p.muted)} data-volume={String(p.volume)} />
  ),
}))

const cursor = { at: { t: '1', utc: '2026-01-01T12:34:56.000Z' }, frame: { utc: '2026-01-01T12:34:56.000Z', frameInSecond: 7 } }

type Motion = Partial<ReplayView['motion']>

function setup(props: Partial<ViewerProps> & { motion?: Motion; behind?: number | null } = {}) {
  const { motion, behind, ...rest } = props
  const { client, send } = fakeReplayClient()
  const view = makeView({ motion: { live: false, speed: 0, cursor, ...motion }, onAir: { behindLiveMs: behind === undefined ? 3000 : behind } })
  const out = render(<Viewer client={client} view={view} programUrl="http://api.test/strom/whep/x" angle="Camera 2" {...rest} />)
  return { ...out, send }
}

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

describe('the picture and its tags', () => {
  it('plays the program video from programUrl', () => {
    setup()
    expect(screen.getAllByTestId('whep')[1]!.dataset.url).toBe('http://api.test/strom/whep/x')
  })
  it('shows LIVE in red when live', () => {
    setup({ motion: { live: true, speed: 1 } })
    expect(screen.getByText('LIVE').className).not.toContain('behind')
  })
  it('shows the distance behind live in amber when paused', () => {
    setup()
    expect(screen.getByText('Paused · −00:03').className).toContain('behind')
    expect(screen.getByText('Paused · −00:03').title).toBe('How far behind live')
  })
  it('prefers the estimate of how far behind', () => {
    const { client } = fakeReplayClient()
    render(<Viewer client={client} view={makeView({ motion: { live: false, speed: 0.5 }, onAir: { behindLiveMs: 1000, behindLiveEstimateMs: 12000 } })} programUrl={null} angle={null} />)
    expect(screen.getByText('Replay 50% · −00:12')).toBeTruthy()
  })
  it('shows the timecode of the cursor, and dashes without one', () => {
    setup()
    expect(screen.getByTitle('Timecode').textContent).toBe('12:34:56:07')
    cleanup()
    setup({ motion: { cursor: null } })
    expect(screen.getByTitle('Timecode').textContent).toBe('--:--:--:--')
  })
  it('shows the angle and the speed Play resumes at while paused', () => {
    setup()
    expect(screen.getByText('Angle: Camera 2 – 1.0x')).toBeTruthy()
    cleanup()
    setup({ resumeSpeed: 0.5 })
    expect(screen.getByText('Angle: Camera 2 – 0.50x')).toBeTruthy()
    cleanup()
    setup({ motion: { speed: -1 } })
    expect(screen.getByText('Angle: Camera 2 – -1.0x')).toBeTruthy()
  })
  it('shows the red frame only when on air', () => {
    const { container } = setup()
    expect(container.querySelector('#vid')!.className).not.toContain('air')
    cleanup()
    const on = setup({ onAir: true })
    expect(on.container.querySelector('#vid')!.className).toContain('air')
  })
  it('shows empty meters with the scale', () => {
    const { container } = setup()
    const bars = [...container.querySelectorAll<HTMLElement>('[data-meter]')]
    expect(bars.map((b) => b.dataset.meter)).toEqual(['L', 'R'])
    expect(bars.every((b) => b.style.height === '0px')).toBe(true)
    expect([...container.querySelectorAll('.scale span')].map((s) => s.textContent)).toEqual(['0', '-6', '-12', '-18', '-24', '-30', '-36', '-40'])
  })
})

describe('the clip tag', () => {
  it('is not there without a clip', () => {
    const { container } = setup()
    expect(container.querySelector('.rp-ctx')).toBeNull()
  })
  it('names the clip and its length, and its x pauses', () => {
    const { send } = setup({ clip: { name: 'Goal', lengthMs: 4200 } })
    expect(screen.getByText('Editing · Goal · 4.2 s')).toBeTruthy()
    fireEvent.click(screen.getByTitle('Close the clip and stay on this frame (Esc)'))
    expect(send).toHaveBeenCalledWith({ cmd: 'pause' })
  })
  it('names the place in the playlist and has no x', () => {
    setup({ clip: { name: 'Goal', lengthMs: 4200 }, playlist: { index: 0, total: 3 } })
    expect(screen.getByText('Playlist 1/3 · Goal')).toBeTruthy()
    expect(screen.queryByTitle('Close the clip and stay on this frame (Esc)')).toBeNull()
  })
  it('calls the playing clip a Clip in the tag', () => {
    setup({ clip: { name: 'Goal', lengthMs: 4200 }, motion: { speed: -1 } })
    expect(screen.getByText('Clip ◀ 100% · −00:03')).toBeTruthy()
  })
  it('says Cued for a cued clip while paused', () => {
    setup({ cued: true })
    expect(screen.getByText('Cued · −00:03')).toBeTruthy()
  })
})

describe('Esc', () => {
  it('leaves the clip: pauses and says so', () => {
    const { send } = setup({ clip: { name: 'Goal', lengthMs: 4200 } })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(send).toHaveBeenCalledWith({ cmd: 'pause' })
    expect(getOverlayState().toast).toEqual({ text: 'Left the clip', show: true })
  })
  it('leaves a playlist entry too', () => {
    const { send } = setup({ clip: { name: 'Goal', lengthMs: 4200 }, playlist: { index: 0, total: 3 } })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('does nothing without a clip', () => {
    const { send } = setup()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(send).not.toHaveBeenCalled()
    expect(getOverlayState().toast.show).toBe(false)
  })
  it('does nothing in a text field, with a modifier held, or while a dialog is open', () => {
    const { send } = setup({ clip: { name: 'Goal', lengthMs: 4200 } })
    const input = document.createElement('input')
    document.body.append(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    input.remove()
    fireEvent.keyDown(document.body, { key: 'Escape', ctrlKey: true })
    act(() => ask({ title: 'Sure?' }, () => {}))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(send).not.toHaveBeenCalled()
  })
})

describe('sound', () => {
  it('is on at -6 dB by default, with the tooltips', () => {
    setup()
    const sw = screen.getByTitle('Sound on/off')
    expect(sw.getAttribute('aria-checked')).toBe('true')
    const slider = screen.getByTitle('Headphones -6 dB') as HTMLInputElement
    expect(slider.value).toBe('-6')
    expect(slider.min).toBe('-40')
    expect(slider.max).toBe('0')
    const w = screen.getAllByTestId('whep')[1]!
    expect(w.dataset.muted).toBe('false')
    expect(Number(w.dataset.volume)).toBeCloseTo(0.501, 3)
  })
  it('mutes with the switch and is remembered after a reload', () => {
    setup()
    fireEvent.click(screen.getByTitle('Sound on/off'))
    expect(screen.getAllByTestId('whep')[1]!.dataset.muted).toBe('true')
    cleanup()
    setup()
    expect(screen.getByTitle('Sound on/off').getAttribute('aria-checked')).toBe('false')
    expect(screen.getAllByTestId('whep')[1]!.dataset.muted).toBe('true')
  })
  it('remembers the slider, and the tooltip follows it', () => {
    setup()
    fireEvent.change(screen.getByTitle('Headphones -6 dB'), { target: { value: '-18' } })
    expect(screen.getByTitle('Headphones -18 dB')).toBeTruthy()
    cleanup()
    setup()
    expect((screen.getByTitle('Headphones -18 dB') as HTMLInputElement).value).toBe('-18')
  })
})

describe('full screen', () => {
  const press = () => fireEvent.click(screen.getByTitle('Full screen'))
  afterEach(() => {
    Reflect.deleteProperty(document, 'fullscreenElement')
    Reflect.deleteProperty(document, 'exitFullscreen')
  })

  it('asks the picture to go full screen', () => {
    const { container } = setup()
    const request = vi.fn().mockResolvedValue(undefined)
    ;(container.querySelector('#vid') as HTMLElement).requestFullscreen = request
    press()
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('leaves full screen when already in it', () => {
    setup()
    const exit = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(document, 'fullscreenElement', { value: document.body, configurable: true })
    Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true })
    press()
    expect(exit).toHaveBeenCalledTimes(1)
  })
  it('swallows a refusal, asynchronous or not, and a browser without the API', async () => {
    const { container } = setup()
    const vid = container.querySelector('#vid') as HTMLElement
    vid.requestFullscreen = vi.fn().mockRejectedValue(new Error('denied'))
    press()
    vid.requestFullscreen = vi.fn(() => {
      throw new Error('denied')
    })
    press()
    vid.requestFullscreen = undefined as never
    press()
    await Promise.resolve()
    expect(getOverlayState().toast.show).toBe(false)
  })
})

describe('the panel', () => {
  it('has no title row', () => {
    const { container } = setup()
    expect(container.querySelector('h2')).toBeNull()
    expect(container.querySelector('.phead')).toBeNull()
  })
  it('uses the shared switch style', () => {
    setup()
    expect(screen.getByTitle('Sound on/off').className).toContain('sw')
  })
})

describe('Take (#83)', () => {
  const prv = { view: makeView(), angle: 'Camera 3', resumeSpeed: 1, onClip: false, clip: null, onClose: () => {} }
  it('is a Take button in the transport row that calls onSendToPgm', () => {
    const onSendToPgm = vi.fn()
    setup({ prv, mode: 'both', active: 'prv', onSendToPgm })
    const take = screen.getByRole('button', { name: 'Take' })
    expect(take.closest('.rp-transport')).not.toBeNull()
    fireEvent.click(take)
    expect(onSendToPgm).toHaveBeenCalledTimes(1)
  })
  it('has no button on the preview picture and no Send to PGM label', () => {
    const { container } = setup({ prv, mode: 'both', active: 'prv', onSendToPgm: vi.fn() })
    expect(container.querySelector('.rp-send')).toBeNull()
    expect(screen.queryByText('Send to PGM')).toBeNull()
    expect(container.querySelector('.rp-vid #take')).toBeNull()
    expect(container.querySelector('.rp-transport #take')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: 'Take' })).toHaveLength(1)
  })
  it('stays in place, greyed with a hint and not clickable, with only PGM showing', () => {
    const onSendToPgm = vi.fn()
    setup({ prv, mode: 'pgm', onSendToPgm })
    const take = screen.getByRole('button', { name: 'Take' }) as HTMLButtonElement
    expect(take.disabled).toBe(true)
    expect(take.title).toBe('Show PRV to use Take')
    fireEvent.click(take)
    expect(onSendToPgm).not.toHaveBeenCalled()
  })
  it('has no button without a handler', () => {
    setup({ prv, mode: 'both', active: 'prv' })
    expect(screen.queryByRole('button', { name: 'Take' })).toBeNull()
  })
})
