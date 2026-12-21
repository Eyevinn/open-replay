import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Viewer, type ViewerProps } from './Viewer'
import { ViewSwitch } from './ViewSwitch'
import { ReplayPage } from './ReplayPage'
import { activeIn, useViewScreens } from './viewScreens'
import type { ViewMode } from './viewerPrefs'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'

vi.mock('../components/WhepVideo', () => ({
  WhepVideo: (p: { url: string | null; label?: string; muted?: boolean }) => <div data-testid={`whep-${p.label}`} data-url={p.url ?? ''} data-muted={String(p.muted)} />,
}))

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

function viewer(props: Partial<ViewerProps> = {}) {
  const { client } = fakeReplayClient()
  return render(<Viewer client={client} view={makeView()} programUrl="http://api.test/pgm" previewUrl="http://api.test/prv" angle="Camera 2" mode="both" active="pgm" {...props} />)
}
const vid = (c: HTMLElement, id: 'vid' | 'vid2') => c.querySelector<HTMLElement>(`#${id}`)!

describe('the switch', () => {
  const sw = (mode: ViewMode) => {
    const onChange = vi.fn()
    const onActivate = vi.fn()
    render(<ViewSwitch mode={mode} onChange={onChange} onActivate={onActivate} />)
    return { onChange, onActivate }
  }
  it('has PRV then PGM, no Both, and the tooltip Which screens to show', () => {
    sw('both')
    const group = screen.getByRole('group', { name: 'Which screens to show' })
    expect(group.getAttribute('title')).toBe('Which screens to show')
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['PRV', 'PGM'])
  })
  it.each([
    ['both', ['PRV', 'PGM']],
    ['prv', ['PRV']],
    ['pgm', ['PGM']],
  ] as const)('in %s, aria-pressed and class on are true exactly for the showing screens', (mode, lit) => {
    sw(mode)
    for (const b of screen.getAllByRole('button')) {
      const isOn = (lit as readonly string[]).includes(b.textContent ?? '')
      expect(b.getAttribute('aria-pressed')).toBe(String(isOn))
      expect(b.classList.contains('on')).toBe(isOn)
    }
  })
  it('gives the tooltips Hide X, X is the only screen showing, Show X', () => {
    const a = sw('both')
    expect(screen.getByText('PRV').title).toBe('Hide PRV')
    expect(screen.getByText('PGM').title).toBe('Hide PGM')
    expect(a.onChange).not.toHaveBeenCalled()
    cleanup()
    sw('pgm')
    expect(screen.getByText('PGM').title).toBe('PGM is the only screen showing')
    expect(screen.getByText('PRV').title).toBe('Show PRV')
    cleanup()
    sw('prv')
    expect(screen.getByText('PRV').title).toBe('PRV is the only screen showing')
    expect(screen.getByText('PGM').title).toBe('Show PGM')
  })
  it('both showing: PRV hides PRV (mode pgm), PGM hides PGM (mode prv)', () => {
    const a = sw('both')
    fireEvent.click(screen.getByText('PRV'))
    expect(a.onChange).toHaveBeenCalledWith('pgm')
    cleanup()
    const b = sw('both')
    fireEvent.click(screen.getByText('PGM'))
    expect(b.onChange).toHaveBeenCalledWith('prv')
  })
  it('one screen showing: the grey toggle turns its screen on (mode both) and makes it active', () => {
    const a = sw('pgm')
    fireEvent.click(screen.getByText('PRV'))
    expect(a.onChange).toHaveBeenCalledWith('both')
    expect(a.onActivate).toHaveBeenCalledWith('prv')
    cleanup()
    const b = sw('prv')
    fireEvent.click(screen.getByText('PGM'))
    expect(b.onChange).toHaveBeenCalledWith('both')
    expect(b.onActivate).toHaveBeenCalledWith('pgm')
  })
  it('the only lit toggle changes nothing and shakes, then stops', () => {
    vi.useFakeTimers()
    try {
      const a = sw('pgm')
      const pgm = screen.getByText('PGM')
      fireEvent.click(pgm)
      expect(a.onChange).not.toHaveBeenCalled()
      expect(a.onActivate).not.toHaveBeenCalled()
      expect(pgm.classList.contains('shake')).toBe(true)
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(pgm.classList.contains('shake')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the page: switch and active screen', () => {
  const page = () => render(<ReplayPage title="G" client={fakeReplayClient().client} programUrl="http://api.test/pgm" previewUrl="http://api.test/prv" />)
  const seg = (c: HTMLElement) => within(c.querySelector<HTMLElement>('#vseg')!)
  const on = () => within(document.querySelector<HTMLElement>('#vseg')!).getAllByRole('button', { pressed: true }).map((b) => b.textContent)

  it('puts the switch just after the title, then the layout button, then the spacer', () => {
    const { container } = page()
    const kids = [...container.querySelector('.rp-head')!.children]
    expect(kids[0]!.tagName).toBe('H1')
    expect(kids[1]!.id).toBe('vseg')
    expect(kids[2]!.id).toBe('layout')
    expect(kids[3]!.className).toBe('sp')
  })
  it('on a first visit shows only PRV, active, with PGM hidden', () => {
    expect(localStorage.getItem('open-replay.replay.view')).toBeNull()
    const { container } = page()
    expect(on()).toEqual(['PRV'])
    expect(vid(container, 'vid2').className).toContain('act')
    expect(container.querySelector<HTMLElement>('#vid')?.style.display).toBe('none')
  })
  it.each(['both', 'prv', 'pgm'] as const)('restores a saved %s after a remount', (m) => {
    localStorage.setItem('open-replay.replay.view', m)
    page()
    expect(on()).toEqual(m === 'both' ? ['PRV', 'PGM'] : [m.toUpperCase()])
  })
  it('saves what the toggles set, and keeps it after a reload', () => {
    localStorage.setItem('open-replay.replay.view', 'both')
    const first = page()
    fireEvent.click(seg(first.container).getByText('PGM'))
    expect(localStorage.getItem('open-replay.replay.view')).toBe('prv')
    first.unmount()
    const { container } = page()
    expect(on()).toEqual(['PRV'])
    expect(vid(container, 'vid2')).toBeTruthy()
    expect(container.querySelector<HTMLElement>('#vid')?.style.display).toBe('none')
    fireEvent.click(seg(container).getByText('PGM'))
    expect(localStorage.getItem('open-replay.replay.view')).toBe('both')
  })
  it('hiding a screen leaves the other active; turning one on makes it active', () => {
    localStorage.setItem('open-replay.replay.view', 'both')
    const { container } = page()
    const s = seg(container)
    fireEvent.click(s.getByText('PGM'))
    expect(container.querySelector<HTMLElement>('#vid')?.style.display).toBe('none')
    expect(vid(container, 'vid2').className).toContain('act')
    fireEvent.click(s.getByText('PGM'))
    expect(on()).toEqual(['PRV', 'PGM'])
    expect(vid(container, 'vid').className).toContain('act')
    expect(vid(container, 'vid2').className).not.toContain('act')
    fireEvent.click(s.getByText('PRV'))
    expect(container.querySelector<HTMLElement>('#vid2')?.style.display).toBe('none')
    fireEvent.click(s.getByText('PRV'))
    expect(vid(container, 'vid2').className).toContain('act')
    expect(vid(container, 'vid').className).not.toContain('act')
  })
  it('the only lit toggle changes nothing on the page', () => {
    const { container } = page()
    localStorage.setItem('open-replay.replay.view', 'pgm')
    cleanup()
    const again = page()
    fireEvent.click(seg(again.container).getByText('PGM'))
    expect(on()).toEqual(['PGM'])
    expect(again.container.querySelector<HTMLElement>('#vid2')?.style.display).toBe('none')
    expect(container).toBeTruthy()
  })
  it('makes a screen active on pointer down, but not on a button inside it', () => {
    localStorage.setItem('open-replay.replay.view', 'both')
    const { container } = page()
    fireEvent.pointerDown(vid(container, 'vid2'))
    expect(vid(container, 'vid2').className).toContain('act')
    fireEvent.pointerDown(screen.getByLabelText('Full screen'))
    expect(vid(container, 'vid2').className).toContain('act')
    fireEvent.pointerDown(vid(container, 'vid'))
    expect(vid(container, 'vid').className).toContain('act')
  })
})

describe('the screens', () => {
  it('shows PRV on the left and PGM on the right, with the label on each', () => {
    const { container } = viewer()
    const ids = [...container.querySelectorAll<HTMLElement>('.rp-vid')].filter((e) => e.style.display !== 'none').map((e) => e.id)
    expect(ids).toEqual(['vid2', 'vid'])
    expect(within(vid(container, 'vid2')).getByText('PRV')).toBeTruthy()
    expect(within(vid(container, 'vid')).getByText('PGM')).toBeTruthy()
  })
  it('keeps the label when only one screen shows', () => {
    // The program meters name both screens always; the labels on the pictures are `.rp-mon`.
    const labels = (c: HTMLElement) => [...c.querySelectorAll('.rp-mon')].map((e) => e.textContent)
    const a = viewer({ mode: 'prv', active: 'prv' })
    expect(labels(a.container)).toEqual(['PRV'])
    a.unmount()
    const b = viewer({ mode: 'pgm' })
    expect(labels(b.container)).toEqual(['PGM'])
  })
  it('puts the full-screen button on PGM only', () => {
    const { container } = viewer()
    expect(within(vid(container, 'vid')).getByLabelText('Full screen')).toBeTruthy()
    expect(within(vid(container, 'vid2')).queryByLabelText('Full screen')).toBeNull()
    expect(screen.getAllByLabelText('Full screen')).toHaveLength(1)
  })
  it('plays programUrl on PGM and previewUrl on PRV', () => {
    viewer()
    expect(screen.getByTestId('whep-Program').dataset.url).toBe('http://api.test/pgm')
    expect(screen.getByTestId('whep-Preview').dataset.url).toBe('http://api.test/prv')
  })
  it('unmutes only the active screen, and the other one when it becomes active', () => {
    const { rerender } = viewer()
    expect(screen.getByTestId('whep-Program').dataset.muted).toBe('false')
    expect(screen.getByTestId('whep-Preview').dataset.muted).toBe('true')
    const { client } = fakeReplayClient()
    rerender(<Viewer client={client} view={makeView()} programUrl="p" previewUrl="v" angle={null} mode="both" active="prv" />)
    expect(screen.getByTestId('whep-Program').dataset.muted).toBe('true')
    expect(screen.getByTestId('whep-Preview').dataset.muted).toBe('false')
  })
  it('stays muted on every screen when the sound switch is off', () => {
    localStorage.setItem('open-replay.replay.sound', 'off')
    viewer()
    expect(screen.getByTestId('whep-Program').dataset.muted).toBe('true')
  })
  it('marks Both for the smaller overlays', () => {
    const { container } = viewer()
    expect(container.querySelector('#viewer')!.className).toContain('both')
    expect(container.querySelector('#viewer')!.getAttribute('data-view')).toBe('both')
  })
})

describe('useViewScreens', () => {
  it('is PRV only, active, by default (a first visit)', () => {
    const { result } = renderHook(useViewScreens)
    expect(result.current.mode).toBe('prv')
    expect(result.current.active).toBe('prv')
  })
  it('keeps the saved PGM alone as the active one, so a saved choice is not overridden', () => {
    localStorage.setItem('open-replay.replay.view', 'pgm')
    expect(renderHook(useViewScreens).result.current.active).toBe('pgm')
  })
  it('starts on the saved screen alone, as the active one', () => {
    localStorage.setItem('open-replay.replay.view', 'prv')
    expect(renderHook(useViewScreens).result.current.active).toBe('prv')
  })
  it('activeIn: a screen that is not shown cannot be active', () => {
    expect(activeIn('pgm', 'prv')).toBe('pgm')
    expect(activeIn('both', 'prv')).toBe('prv')
  })
})

describe('a popped-out window (#47)', () => {
  it('starts on PGM whatever the browser saved, and saves nothing', () => {
    localStorage.setItem('open-replay.replay.view', 'prv')
    const { result } = renderHook(() => useViewScreens({ popped: true }))
    expect(result.current.mode).toBe('pgm')
    expect(result.current.active).toBe('pgm')
    act(() => result.current.setMode('prv'))
    expect(result.current.active).toBe('prv')
    expect(localStorage.getItem('open-replay.replay.view')).toBe('prv')
    localStorage.setItem('open-replay.replay.view', 'both')
    act(() => result.current.setMode('pgm'))
    expect(localStorage.getItem('open-replay.replay.view')).toBe('both')
  })
})

describe('the active screen is the replay\'s (ADR-0025)', () => {
  const shared = (screen: 'pgm' | 'prv' | null, set = vi.fn().mockResolvedValue({})) => ({ screen, set })

  it('follows the shared one when another window moves it, with both screens on view', () => {
    localStorage.setItem('open-replay.replay.view', 'both')
    const set = vi.fn().mockResolvedValue({})
    const { result, rerender } = renderHook(({ s }) => useViewScreens({ shared: shared(s, set) }), { initialProps: { s: 'prv' as 'pgm' | 'prv' } })
    expect(result.current.active).toBe('prv')
    rerender({ s: 'pgm' })
    expect(result.current.active).toBe('pgm')
    expect(set).not.toHaveBeenCalled() // reading it does not write it back
  })
  it('opens on the shared screen, not on the default', () => {
    localStorage.setItem('open-replay.replay.view', 'both')
    expect(renderHook(() => useViewScreens({ shared: shared('pgm') })).result.current.active).toBe('pgm')
  })
  it('sets it through the shared one when a screen is clicked or the PRV / PGM switch is used, and Both leaves it', () => {
    localStorage.setItem('open-replay.replay.view', 'both')
    const set = vi.fn().mockResolvedValue({})
    const { result } = renderHook(() => useViewScreens({ shared: shared('prv', set) }))
    act(() => result.current.activate('pgm'))
    expect(set).toHaveBeenLastCalledWith('pgm')
    expect(result.current.active).toBe('pgm') // at once, before the answer
    act(() => result.current.setMode('prv'))
    expect(set).toHaveBeenLastCalledWith('prv')
    set.mockClear()
    act(() => result.current.setMode('both'))
    expect(set).not.toHaveBeenCalled()
  })
  it('keeps the view mode in this browser, whatever the other windows do', () => {
    localStorage.setItem('open-replay.replay.view', 'prv')
    const { result, rerender } = renderHook(({ s }) => useViewScreens({ shared: shared(s) }), { initialProps: { s: 'prv' as 'pgm' | 'prv' } })
    rerender({ s: 'pgm' })
    expect(result.current.mode).toBe('prv')
    expect(result.current.active).toBe('prv') // a screen that is not shown cannot be active
    expect(localStorage.getItem('open-replay.replay.view')).toBe('prv')
  })
  it('puts the other windows\' screen back and says so when the replay refuses', async () => {
    localStorage.setItem('open-replay.replay.view', 'both')
    const set = vi.fn().mockRejectedValue(new Error('Strom is not answering'))
    const { result } = renderHook(() => useViewScreens({ shared: shared('prv', set) }))
    await act(async () => result.current.activate('pgm'))
    expect(result.current.active).toBe('prv')
  })
  it('keeps its own and writes it over REST while the socket is down (the shared value is null)', () => {
    localStorage.setItem('open-replay.replay.view', 'both')
    const set = vi.fn().mockResolvedValue({})
    const { result } = renderHook(() => useViewScreens({ shared: shared(null, set) }))
    expect(result.current.active).toBe('prv')
    act(() => result.current.activate('pgm'))
    expect(result.current.active).toBe('pgm')
    expect(set).toHaveBeenCalledWith('pgm')
  })
  it('a popped-out window keeps its own: it does not read the shared one and does not write it', () => {
    const set = vi.fn().mockResolvedValue({})
    const { result, rerender } = renderHook(({ s }) => useViewScreens({ popped: true, shared: shared(s, set) }), { initialProps: { s: 'prv' as 'pgm' | 'prv' } })
    expect(result.current.active).toBe('pgm') // its own start, not the shared prv
    act(() => result.current.setMode('both'))
    act(() => result.current.activate('prv'))
    expect(result.current.active).toBe('prv')
    rerender({ s: 'pgm' }) // another window moves the shared one
    expect(result.current.active).toBe('prv')
    expect(set).not.toHaveBeenCalled()
  })
})
