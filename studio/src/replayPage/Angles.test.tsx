import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Angles } from './Angles'
import { tileFill, tileWidth } from './anglesLogic'
import { ask } from './overlays'
import { resetOverlays } from './overlays/overlayStore'
import * as replayApi from '../lib/replayApi'
import { useMixerPoll } from '../lib/useProgramAngle'

vi.mock('../components/WhepVideo', () => ({ WhepVideo: ({ url }: { url: string }) => <video data-url={url} /> }))
vi.mock('./overlays', async (orig) => ({ ...(await orig<typeof import('./overlays')>()), toast: vi.fn() }))

import { toast } from './overlays'

const sources = [
  { index: 0, label: 'Camera 1', url: 'u0' },
  { index: 1, label: 'Camera 2', url: 'u1' },
  { index: 2, label: 'Camera 3', url: 'u2' },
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

const show = (program = 0) => render(<Angles groupId="g" sources={sources} program={program} />)
const key = (k: string, init: KeyboardEventInit = {}, target: EventTarget = window) =>
  act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))

describe('tile width', () => {
  it('is 184 at most and shrinks for a narrow row', () => {
    expect(tileWidth(813.6, 4)).toBe(184)
    expect(tileWidth(813.6, 8)).toBeCloseTo(92.95, 2)
  })
})

describe('the Angles row', () => {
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

  it('ignores keys in a field, with a modifier, or while a dialog is open', () => {
    render(
      <>
        <input aria-label="f" />
        <Angles groupId="g" sources={sources} program={0} />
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
    rerender(<Angles groupId="g" sources={sources} program={2} />)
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
  const prv = (over: Partial<Parameters<typeof Angles>[0]> = {}) => render(<Angles groupId="g-prv" sources={sources} program={1} screen="prv" {...over} />)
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

  it('cues a clip loaded on PRV again from the camera clicked, instead of cutting', async () => {
    const recue = vi.fn(async () => undefined)
    const save = vi.fn()
    prv({ sticky: { entry: null, clip: { name: 'Goal', camera: 0, where: 'prv', save, recue } } })
    fireEvent.click(tile(2))
    await waitFor(() => expect(recue).toHaveBeenCalledWith(2))
    expect(save).toHaveBeenCalledWith(2)
    expect(calls).toEqual([])
  })
})

describe('tile fill', () => {
  const ratio = 1.6
  it('keeps one row when more rows give no bigger tile', () => {
    // 3 tiles, 500 wide, 200 high: one row gives 160; two rows only 152
    const w = tileFill(500, 200, 3)
    expect(w).toBeCloseTo(160, 5)
    expect(w / ratio).toBeLessThanOrEqual(200)
  })
  it('uses more rows when that gives bigger tiles: 8 tiles in a wide, tall panel give 2 rows', () => {
    const w = tileFill(900, 280, 8)
    expect(w).toBeGreaterThan(tileWidth(900, 8))
    expect(w).toBeCloseTo(Math.min((900 - 30) / 4, ((280 - 10) / 2) * ratio), 5) // 4 per row, 2 rows
    expect(2 * (w / ratio) + 10).toBeLessThanOrEqual(280)
    expect(4 * w + 30).toBeLessThanOrEqual(900)
  })
  it('is never under tileWidth, even when the panel has no height', () => {
    expect(tileFill(813.6, 0, 8)).toBeCloseTo(tileWidth(813.6, 8), 5)
    expect(tileFill(813.6, 10, 8)).toBeCloseTo(tileWidth(813.6, 8), 5)
    expect(tileFill(813.6, 10, 4)).toBe(184)
  })
  it('is never over 360', () => {
    expect(tileFill(3000, 2000, 2)).toBe(360)
    expect(tileFill(3000, 2000, 1)).toBe(360)
  })
  it('makes 16:10 tiles that fit both the row width and the height', () => {
    for (const [rw, h, n] of [[700, 300, 8], [1200, 400, 5], [500, 500, 7], [900, 150, 6]] as const) {
      const w = tileFill(rw, h, n)
      const rows = Math.ceil(n / Math.max(1, Math.floor((rw + 10) / (w + 10))))
      if (w > tileWidth(rw, n)) {
        expect(Math.ceil(n / rows) * w + 10 * (Math.ceil(n / rows) - 1)).toBeLessThanOrEqual(rw + 0.001)
        expect(rows * (w / ratio) + 10 * (rows - 1)).toBeLessThanOrEqual(h + 0.001)
      }
    }
  })
})

describe('fill prop', () => {
  it('gives #angles the class fill; without it the class is absent', () => {
    const a = render(<Angles groupId="g" sources={sources} program={0} fill />)
    expect(a.container.querySelector('#angles')!.classList.contains('fill')).toBe(true)
    a.unmount()
    const b = render(<Angles groupId="g" sources={sources} program={0} />)
    expect(b.container.querySelector('#angles')!.classList.contains('fill')).toBe(false)
  })
})
