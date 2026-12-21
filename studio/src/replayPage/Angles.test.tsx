import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Angles } from './Angles'
import { ask } from './overlays'
import { resetOverlays } from './overlays/overlayStore'
import * as replayApi from '../lib/replayApi'
import { useMixerPoll } from '../lib/useProgramAngle'
import { sharedState } from '../lib/replayShared/fakeSocket'

vi.mock('../components/WhepVideo', () => ({ WhepVideo: ({ url }: { url: string }) => <video data-url={url} /> }))
vi.mock('./overlays', async (orig) => ({ ...(await orig<typeof import('./overlays')>()), toast: vi.fn() }))

import { toast } from './overlays'
import { stripFor } from './testStrip'

const sources = [
  { index: 0, label: 'Camera 1' },
  { index: 1, label: 'Camera 2' },
  { index: 2, label: 'Camera 3' },
]
const calls: string[] = []

beforeEach(() => {
  calls.length = 0
  vi.spyOn(replayApi, 'cutToProgram').mockImplementation(async (g, i) => (calls.push(g === 'g' ? `cut ${i}` : `cut ${g} ${i}`), { program: i }))
  vi.mocked(toast).mockClear()
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.restoreAllMocks()
})

const show = (program = 0) => render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={program} />)
const key = (k: string, init: KeyboardEventInit = {}, target: EventTarget = window) =>
  act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))

describe('the Angles strip', () => {
  it('shows one tile per source in order, program in teal', () => {
    show(1)
    const names = [...document.querySelectorAll('.ang .nm')].map((n) => n.textContent)
    expect(names).toEqual(['Camera 1', 'Camera 2', 'Camera 3'])
    expect(screen.getByTestId('angle-1').className).toContain('on')
    expect(screen.getByTestId('angle-0').className).not.toContain('on')
  })

  it('cuts the camera straight to program on a click', async () => {
    show(0)
    fireEvent.click(screen.getByTestId('angle-2'))
    expect(screen.getByTestId('angle-2').className).toContain('on')
    await waitFor(() => expect(calls).toEqual(['cut 2']))
  })

  it('sends nothing for the tile on program', () => {
    show(0)
    fireEvent.click(screen.getByTestId('angle-0'))
    expect(calls).toEqual([])
  })

  it('switches with keys 1 to 9, and ignores a key with no tile', async () => {
    show(0)
    key('2')
    await waitFor(() => expect(calls).toEqual(['cut 1']))
    calls.length = 0
    key('9')
    expect(calls).toEqual([])
  })

  it('the numpad digits pick a camera like the digits above the letters', async () => {
    show(0)
    key('2', { code: 'Numpad2' })
    await waitFor(() => expect(calls).toEqual(['cut 1']))
  })

  it('ignores keys in a field, with a modifier, or while a dialog is open', () => {
    render(
      <>
        <input aria-label="f" />
        <Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} />
      </>,
    )
    key('2', {}, screen.getByLabelText('f'))
    key('2', { ctrlKey: true })
    key('2', { shiftKey: true })
    act(() => void ask({ title: 'Sure?' } as never, () => {}))
    key('2')
    expect(calls).toEqual([])
  })

  it('the speaker toggles hearing without switching', () => {
    show(0)
    fireEvent.click(screen.getByLabelText('Hear Camera 2'))
    expect(calls).toEqual([])
    expect(screen.getByTestId('angle-1').className).toContain('hear')
    expect(screen.getByTestId('angle-0').className).not.toContain('hear')
    fireEvent.click(screen.getByLabelText('Hear Camera 2'))
    expect(screen.getByTestId('angle-0').className).toContain('hear')
  })

  it('rolls back and shows a toast when the switch fails', async () => {
    vi.spyOn(replayApi, 'cutToProgram').mockRejectedValue(new Error('503'))
    show(0)
    fireEvent.click(screen.getByTestId('angle-1'))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Could not switch to Camera 2: 503'))
    expect(screen.getByTestId('angle-1').className).not.toContain('on')
    expect(screen.getByTestId('angle-0').className).toContain('on')
  })

  it('follows a new program from the poll', () => {
    const { rerender } = show(0)
    rerender(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={2} />)
    expect(screen.getByTestId('angle-2').className).toContain('on')
    expect(screen.getByTestId('angle-0').className).not.toContain('on')
  })
})

describe('the mixer poll', () => {
  const flow = (program: number | null) => ({ mixer: { program } })
  it('reads the status every 3 s, for both flows', async () => {
    vi.useFakeTimers()
    const st = { running: true, ...flow(0), prv: flow(1) } as never
    vi.spyOn(replayApi, 'replayStatus').mockResolvedValue({ running: true, ...flow(2), prv: flow(0) } as never)
    const { result } = renderHook(() => useMixerPoll('g', st))
    expect(result.current[0]).toEqual({ pgm: { program: 0 }, prv: { program: 1 } })
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)))
    expect(result.current[0]).toEqual({ pgm: { program: 2 }, prv: { program: 0 } })
    vi.useRealTimers()
  })

  describe('with the shared socket (ADR-0025)', () => {
    const st = { running: true, ...flow(0), prv: flow(1) } as never
    afterEach(() => vi.useRealTimers())

    it('shows a cut from another client at once, without waiting for a poll', () => {
      vi.useFakeTimers()
      const status = vi.spyOn(replayApi, 'replayStatus').mockResolvedValue({ running: true, ...flow(0), prv: flow(1) } as never)
      const { result, rerender } = renderHook(({ s }) => useMixerPoll('g', st, { shared: s }), { initialProps: { s: sharedState({ pgm: 0, prv: 1 }) as never } })
      expect(result.current[0]).toEqual({ pgm: { program: 0 }, prv: { program: 1 } })
      rerender({ s: sharedState({ pgm: 2, prv: 1 }) as never })
      expect(result.current[0]).toEqual({ pgm: { program: 2 }, prv: { program: 1 } })
      expect(status).not.toHaveBeenCalled()
    })
    it('checks the status only every 10 s while the socket is up, and every 3 s while it is down', async () => {
      vi.useFakeTimers()
      const status = vi.spyOn(replayApi, 'replayStatus').mockResolvedValue({ running: true, ...flow(0), prv: flow(1) } as never)
      const { rerender } = renderHook(({ s }) => useMixerPoll('g', st, { shared: s }), { initialProps: { s: sharedState() as never } })
      await act(async () => void (await vi.advanceTimersByTimeAsync(9_999)))
      expect(status).not.toHaveBeenCalled()
      await act(async () => void (await vi.advanceTimersByTimeAsync(1)))
      expect(status).toHaveBeenCalledTimes(1)
      rerender({ s: null as never }) // the socket went down: polling as before
      status.mockClear()
      await act(async () => void (await vi.advanceTimersByTimeAsync(9_000)))
      expect(status).toHaveBeenCalledTimes(3)
    })
    it('leaves a screen alone whose input the socket does not say', () => {
      const { result } = renderHook(() => useMixerPoll('g', st, { shared: sharedState({ pgm: null, prv: 2 }) as never }))
      expect(result.current[0]).toEqual({ pgm: { program: 0 }, prv: { program: 2 } })
    })
    it('does not follow a replay that is not running', () => {
      const { result } = renderHook(() => useMixerPoll('g', st, { shared: sharedState({ pgm: 2, running: false }) as never }))
      expect(result.current[0].pgm).toEqual({ program: 0 })
    })
  })

  it('takes one flow\'s mixer at once after a cut of ours, and leaves the other alone', () => {
    const st = { running: true, ...flow(0), prv: flow(1) } as never
    const { result } = renderHook(() => useMixerPoll('g', st))
    act(() => result.current[1]({ prv: { program: 2 } }))
    expect(result.current[0]).toEqual({ pgm: { program: 0 }, prv: { program: 2 } })
  })

  it('has no program for PRV on a replay without a PRV flow', () => {
    const st = { running: true, ...flow(0), prv: null } as never
    expect(renderHook(() => useMixerPoll('g', st)).result.current[0].prv).toEqual({ program: null })
  })
})

describe('a camera click with PRV selected (ADR-0013)', () => {
  // PRV is a flow of its own: its strip, its program and its cuts. Nothing here touches PGM's.
  const prv = (over: Partial<Parameters<typeof Angles>[0]> = {}) => render(<Angles groupId="g-prv" sources={sources} strip={stripFor(sources)} program={1} screen="prv" {...over} />)
  const tile = (i: number) => screen.getByTestId(`angle-${i}`)

  it('cuts PRV\'s own flow to the camera, addressed by its own group id', async () => {
    const onProgram = vi.fn()
    prv({ onProgram })
    fireEvent.click(tile(2))
    await waitFor(() => expect(onProgram).toHaveBeenCalledWith(2))
    expect(calls).toEqual(['cut g-prv 2'])
  })

  it('outlines the camera on PRV\'s program', () => {
    prv()
    expect(tile(1).className).toContain('on')
    expect(tile(0).className).not.toContain('on')
  })

  it('does nothing for the camera PRV shows already', () => {
    prv()
    fireEvent.click(tile(1))
    expect(calls).toEqual([])
  })

  it('says so, and goes back to the outline it had, when the cut fails', async () => {
    vi.spyOn(replayApi, 'cutToProgram').mockRejectedValue(new Error('Strom would not cut'))
    prv()
    fireEvent.click(tile(2))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Could not switch to Camera 3: Strom would not cut'))
    expect(tile(1).className).toContain('on')
  })

  it('points the clip player at the camera clicked, instead of cutting, and does not save it', async () => {
    const recue = vi.fn(async () => undefined)
    const save = vi.fn()
    prv({ sticky: { entry: null, clip: { name: 'Goal', camera: 0, where: 'prv', save, recue } } })
    fireEvent.click(tile(2))
    await waitFor(() => expect(recue).toHaveBeenCalledWith(2))
    expect(save).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })
})

describe('the strip', () => {
  it('is one video of every camera, with a tile over each camera where the strip has it', () => {
    show(0)
    expect(document.querySelectorAll('video')).toHaveLength(1)
    expect(document.querySelector('video')!.getAttribute('data-url')).toBe('strip')
    const t = screen.getByTestId('angle-1') as HTMLElement
    expect(parseFloat(t.style.left)).toBeCloseTo(33.33, 1)
    expect(parseFloat(t.style.width)).toBeCloseTo(33.33, 1)
    expect(t.style.height).toBe('100%')
  })
  it('has two rows when the strip has them', () => {
    const two = { url: 'strip', width: 960, height: 540, tiles: [{ index: 0, x: 0, y: 0, width: 480, height: 270 }, { index: 1, x: 480, y: 0, width: 480, height: 270 }, { index: 2, x: 0, y: 270, width: 480, height: 270 }] }
    render(<Angles groupId="g" sources={sources} strip={two} program={0} />)
    expect((screen.getByTestId('angle-2') as HTMLElement).style.top).toBe('50%')
    expect((screen.getByTestId('angle-2') as HTMLElement).style.left).toBe('0%')
  })
  it('shows nothing for a flow that has none', () => {
    render(<Angles groupId="g" sources={sources} strip={null} program={0} />)
    expect(document.querySelectorAll('video')).toHaveLength(0)
  })
})

describe('fill prop', () => {
  it('gives #angles the class fill; without it the class is absent', () => {
    const a = render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} fill />)
    expect(a.container.querySelector('#angles')!.classList.contains('fill')).toBe(true)
    a.unmount()
    const b = render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} />)
    expect(b.container.querySelector('#angles')!.classList.contains('fill')).toBe(false)
  })
})

describe('the camera level bars', () => {
  const showLevels = (levels?: Record<string, { peak: number[]; rms: number[] }>) => render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} levels={levels} />)
  it('puts a level bar on the tile of each camera that has a level, cam1 on the first tile', () => {
    showLevels({ cam1: { peak: [-6, -9], rms: [-12, -15] }, cam3: { peak: [-30, -31], rms: [-40, -41] } })
    expect(screen.getByTestId('angle-0').querySelector('[role=meter]')!.getAttribute('aria-label')).toBe('Camera 1 level')
    expect(screen.getByTestId('angle-0').querySelector('[role=meter]')!.getAttribute('aria-valuenow')).toBe('-6')
    expect(screen.getByTestId('angle-1').querySelector('[role=meter]')).toBeNull()
    expect(screen.getByTestId('angle-2').querySelector('[role=meter]')!.getAttribute('aria-valuenow')).toBe('-30')
  })
  it('draws no bar when there are no levels', () => {
    showLevels({})
    expect(document.querySelectorAll('.ang [role=meter]')).toHaveLength(0)
    cleanup()
    showLevels()
    expect(document.querySelectorAll('.ang [role=meter]')).toHaveLength(0)
  })
  it('draws no bar for a camera whose peak list is empty (no -Infinity)', () => {
    showLevels({ cam1: { peak: [], rms: [] }, cam3: { peak: [-30], rms: [-40] } })
    expect(screen.getByTestId('angle-0').querySelector('[role=meter]')).toBeNull()
    expect(screen.getByTestId('angle-2').querySelector('[role=meter]')!.getAttribute('aria-valuenow')).toBe('-30')
  })
  it('does not take the click from the tile', () => {
    showLevels({ cam3: { peak: [-6, -9], rms: [-12, -15] } })
    fireEvent.click(screen.getByTestId('angle-2').querySelector('[role=meter]')!)
    expect(calls).toEqual(['cut 2'])
  })
})
