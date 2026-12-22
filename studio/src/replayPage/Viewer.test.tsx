import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ask } from './overlays'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { Viewer, type ViewerProps } from './Viewer'
import type { ReplayView } from '../lib/replayV3/types'
import { fakeReplayClient, makeView } from './testView'

vi.mock('../components/WhepVideo', () => ({
  WhepVideo: (p: { url: string | null; muted?: boolean; volume?: number; audioTracks?: number; gains?: number[] }) => (
    <div data-testid="whep" data-url={p.url ?? ''} data-muted={String(p.muted)} data-volume={String(p.volume)} data-tracks={p.audioTracks} data-gains={p.gains?.join()} />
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
  it('shows an empty PGM and PRV meter without a scale, both at once', () => {
    const { container } = setup({ mode: 'both' })
    const meters = screen.getAllByRole('meter')
    expect(meters.map((m) => m.getAttribute('aria-label'))).toEqual(['PRV level', 'PGM level']) // PRV's is left of the pictures, PGM's right
    expect(meters.every((m) => m.getAttribute('aria-valuenow') === '-60' && m.getAttribute('aria-valuetext') === 'silent')).toBe(true)
    expect(container.querySelector('.scale')).toBeNull()
  })
  it('drives the two meters from the feed, whichever screen is selected', () => {
    const frame = { pgm: { peak: [-12, -20], rms: [-18, -26] }, prv: { peak: [-3, -40], rms: [-9, -46] } }
    for (const active of ['pgm', 'prv'] as const) {
      setup({ active, mode: 'both', meters: { frame, muted: { pgm: false, prv: false } } })
      const [prv, pgm] = screen.getAllByRole('meter')
      expect(pgm!.getAttribute('aria-valuenow')).toBe('-12')
      expect(prv!.getAttribute('aria-valuenow')).toBe('-3')
      expect(prv!.getAttribute('aria-valuetext')).toBe('-3.0 dB')
      expect(screen.queryByText('muted')).toBeNull()
      cleanup()
    }
  })
  it('says muted on a meter whose program is not at 1x, so a quiet meter is not read as broken', () => {
    setup({ mode: 'both', meters: { frame: {}, muted: { pgm: true, prv: false } } })
    const flag = screen.getByText('muted')
    expect(flag.closest('.mtr')!.getAttribute('data-screen')).toBe('pgm')
    expect(flag.title).toContain('1x')
  })
})

describe('the track meters (#271)', () => {
  const at = (db: number) => ({ peak: [db, db - 3], rms: [db - 6, db - 9] })
  const channels = [{ index: 0, label: 'Ambience' }, { index: 1, label: '' }, { index: 2, label: 'Commentator' }]
  const bars = (screenId: string) => [...document.querySelectorAll(`[data-meter="${screenId}"] [role=meter]`)]
  const meters = (pgm: (ReturnType<typeof at> | null)[]) => ({ frame: { pgm: at(-6), tracks: { pgm, prv: [at(-20), at(-20), at(-20), at(-20)] } }, muted: { pgm: false, prv: false } })

  it('shows one bar per track on both screens, each named on hover by its track and label', () => {
    setup({ mode: 'both', meters: meters([at(-10), at(-20), at(-30), at(-40)]), channels: { pgm: channels } })
    expect(bars('prv')).toHaveLength(4)
    expect(bars('pgm').map((b) => b.getAttribute('title'))).toEqual(['A1: Ambience', 'A2', 'A3: Commentator', 'A4'])
    expect(bars('pgm').map((b) => b.getAttribute('aria-valuenow'))).toEqual(['-10', '-20', '-30', '-40'])
    expect(document.querySelector('.scale')).toBeNull()
    expect(document.querySelector('.lvl-read')).toBeNull()
  })
  it('keeps the bar of a track the camera does not have, or that is turned off, in its place and empty', () => {
    setup({ mode: 'both', meters: meters([at(-10), at(-120), at(-30), null]), channels: { pgm: channels } })
    const pgm = bars('pgm')
    expect(pgm).toHaveLength(4)
    expect(pgm.map((b) => b.getAttribute('aria-valuetext'))).toEqual(['-10.0 dB', 'silent', '-30.0 dB', 'silent'])
    for (const empty of [pgm[1]!, pgm[3]!]) expect(empty.querySelector('.lvl-hold')).toBeNull()
  })
  it('does not dim a bar', () => {
    setup({ mode: 'both', meters: { ...meters([at(-10)]), muted: { pgm: true, prv: true } } })
    expect(document.querySelector('.lvl.muted')).toBeNull()
  })
  it('keeps the one stereo meter without track mode', () => {
    setup({ mode: 'both', meters: { frame: { pgm: at(-6), prv: at(-9) }, muted: { pgm: false, prv: false } }, channels: { pgm: channels } })
    expect(bars('pgm')).toHaveLength(1)
    expect(bars('pgm')[0]!.querySelectorAll('.lvl-ch')).toHaveLength(2)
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

describe('the headphone mixer (#272)', () => {
  const level = { peak: [-12, -12], rms: [-18, -18] }
  const meters = { frame: { tracks: { pgm: [level, level, level], prv: [level, level, level] } }, muted: { pgm: false, prv: false } }
  const track = { mode: 'both' as const, audioTracks: { pgm: 3, prv: 3 }, meters, channels: { pgm: [{ index: 2, label: 'Commentator' }] } }
  const gains = () => screen.getAllByTestId('whep').map((v) => v.dataset.gains) // PRV, PGM
  const button = () => screen.getByRole('button', { name: 'Headphone tracks' })
  const mute = (name: string) => screen.getByRole('button', { name: `Mute ${name} in the headphones` })

  it('is only there when the video carries its tracks apart', () => {
    setup({ mode: 'both' })
    expect(screen.queryByRole('button', { name: 'Headphone tracks' })).toBeNull()
  })
  it('opens and closes on the button, and closes on a press outside', () => {
    setup(track)
    fireEvent.click(button())
    expect(screen.getByRole('group', { name: 'Headphone mixer' })).toBeTruthy()
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(mute('A3 Commentator')).toBeTruthy()
    fireEvent.pointerDown(mute('A1'))
    expect(screen.queryByRole('group', { name: 'Headphone mixer' })).toBeTruthy()
    fireEvent.click(button())
    expect(screen.queryByRole('group', { name: 'Headphone mixer' })).toBeNull()
    fireEvent.click(button())
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('group', { name: 'Headphone mixer' })).toBeNull()
  })
  it('mutes a track on both screens, dims its bars, sends nothing and keeps the choice', () => {
    const { send } = setup(track)
    fireEvent.click(button())
    fireEvent.click(mute('A3 Commentator'))
    expect(gains()).toEqual(['1,1,0', '1,1,0'])
    expect(mute('A3 Commentator').getAttribute('aria-pressed')).toBe('true')
    for (const name of ['Headphones A3 Commentator level', 'PGM A3: Commentator level', 'PRV A3 level']) expect(screen.getByRole('meter', { name }).className).toContain('off')
    expect(screen.getByRole('meter', { name: 'PRV A3 level' }).getAttribute('aria-valuenow')).toBe('-12')
    expect(send).not.toHaveBeenCalled()
    cleanup()
    setup(track)
    expect(gains()).toEqual(['1,1,0', '1,1,0'])
  })
  it('leaves PGM as it goes out while a clip plays on it, and keeps PRV muted', () => {
    localStorage.setItem('open-replay.replay.mutedTracks', '[2]')
    setup({ ...track, clipOnPgm: true })
    expect(gains()).toEqual(['1,1,0', '1,1,1'])
    expect(screen.getByRole('meter', { name: 'PGM A3: Commentator level' }).className).not.toContain('off')
    expect(screen.getByRole('meter', { name: 'PRV A3 level' }).className).toContain('off')
  })
})
