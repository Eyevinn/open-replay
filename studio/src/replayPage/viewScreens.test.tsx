import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Viewer, type ViewerProps } from './Viewer'
import { ViewSwitch } from './ViewSwitch'
import { ReplayPage } from './ReplayPage'
import { activeIn, useViewScreens } from './viewScreens'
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
  it('has Both, PRV, PGM in that order and the tooltip Which screens to show', () => {
    render(<ViewSwitch mode="both" onChange={() => {}} />)
    expect(screen.getByTitle('Which screens to show')).toBeTruthy()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Both', 'PRV', 'PGM'])
  })
  it('marks the chosen button teal (on) and reports a click', () => {
    const onChange = vi.fn()
    render(<ViewSwitch mode="prv" onChange={onChange} />)
    expect(screen.getByText('PRV').className).toBe('on')
    expect(screen.getByText('Both').className).toBe('')
    fireEvent.click(screen.getByText('PGM'))
    expect(onChange).toHaveBeenCalledWith('pgm')
  })
})

describe('the page: switch and active screen', () => {
  const page = () => render(<ReplayPage title="G" client={fakeReplayClient().client} programUrl="http://api.test/pgm" previewUrl="http://api.test/prv" />)
  const on = () => screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)

  it('puts the switch between the spacer and the Connected pill', () => {
    const { container } = page()
    const head = container.querySelector('.rp-head')!
    const kids = [...head.children]
    expect(kids.indexOf(container.querySelector('.sp')!) + 1).toBe(kids.indexOf(container.querySelector('#vseg')!))
    expect(kids.indexOf(container.querySelector('#vseg')!) + 1).toBe(kids.indexOf(container.querySelector('.rp-pill')!))
  })
  it('starts on Both, with PGM active, and shows both screens', () => {
    const { container } = page()
    expect(on()).toEqual(['Both'])
    expect(vid(container, 'vid2')).toBeTruthy()
    expect(vid(container, 'vid').className).toContain('act')
    expect(vid(container, 'vid2').className).not.toContain('act')
  })
  it('keeps the choice after a reload', () => {
    const first = page()
    fireEvent.click(within(first.container.querySelector<HTMLElement>('#vseg')!).getByText('PRV'))
    first.unmount()
    const { container } = page()
    expect(on()).toEqual(['PRV'])
    expect(vid(container, 'vid2')).toBeTruthy()
    expect(container.querySelector('#vid')).toBeNull()
  })
  it('PRV and PGM show that screen alone and make it active; Both keeps the active one', () => {
    const { container } = page()
    const seg = within(container.querySelector<HTMLElement>('#vseg')!)
    fireEvent.click(seg.getByText('PRV'))
    expect(container.querySelector('#vid')).toBeNull()
    expect(vid(container, 'vid2').className).toContain('act')
    fireEvent.click(seg.getByText('Both'))
    expect(vid(container, 'vid2').className).toContain('act')
    expect(vid(container, 'vid').className).not.toContain('act')
    fireEvent.click(seg.getByText('PGM'))
    expect(container.querySelector('#vid2')).toBeNull()
    expect(vid(container, 'vid').className).toContain('act')
    fireEvent.click(seg.getByText('Both'))
    expect(vid(container, 'vid').className).toContain('act')
  })
  it('makes a screen active on pointer down, but not on a button inside it', () => {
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
    const ids = [...container.querySelectorAll('.rp-vid')].map((e) => e.id)
    expect(ids).toEqual(['vid2', 'vid'])
    expect(within(vid(container, 'vid2')).getByText('PRV')).toBeTruthy()
    expect(within(vid(container, 'vid')).getByText('PGM')).toBeTruthy()
  })
  it('keeps the label when only one screen shows', () => {
    const a = viewer({ mode: 'prv', active: 'prv' })
    expect(within(a.container).getByText('PRV')).toBeTruthy()
    expect(within(a.container).queryByText('PGM')).toBeNull()
    a.unmount()
    const b = viewer({ mode: 'pgm' })
    expect(within(b.container).getByText('PGM')).toBeTruthy()
    expect(within(b.container).queryByText('PRV')).toBeNull()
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
  it('takes the meters from the active screen', () => {
    const { container } = viewer({ active: 'prv' })
    expect(container.querySelector('.rp-mtr')!.getAttribute('data-source')).toBe('prv')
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
  it('is Both with PGM active by default', () => {
    const { result } = renderHook(useViewScreens)
    expect(result.current.mode).toBe('both')
    expect(result.current.active).toBe('pgm')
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
