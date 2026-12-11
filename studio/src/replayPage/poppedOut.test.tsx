import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplayPage } from './ReplayPage'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'
import { PANELS, type PanelId } from './panelsLogic'

vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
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
  vi.restoreAllMocks()
  document.title = ''
})

const SEL: Record<PanelId, string> = { screens: '#viewer', speed: '.speed', clip: '.a-snab', cameras: '.a-ang', library: '.a-pl', output: '.a-ut' }
const solo = (panel: PanelId) => render(<ReplayPage title="Demo Production" client={fakeReplayClient().client} programUrl="p" previewUrl="v" panel={panel} />)

describe('a popped-out panel', () => {
  it.each(PANELS)('%s shows only that panel, under a header with its name', (panel) => {
    const { container } = solo(panel)
    for (const p of PANELS) expect(container.querySelector(SEL[p]) !== null, p).toBe(p === panel)
    expect(container.querySelector('.rp.solo')).not.toBeNull()
    expect(container.querySelector('.rp-layout')).toBeNull() // no strip
    expect(container.querySelector('.gear')).toBeNull()
    const head = container.querySelector('header')!
    expect(head.querySelector('h1')!.textContent).toBe({ screens: 'Screens', speed: 'Speed', clip: 'Replay and clip', cameras: 'Cameras', library: 'Clips and playlist', output: 'Output' }[panel])
  })

  it('Speed alone has no timeline or transport; Screens carries them', () => {
    expect(solo('speed').container.querySelector('.rp-scrub')).toBeNull()
    cleanup()
    const { container } = solo('screens')
    expect(container.querySelector('#prog .rp-scrub')).not.toBeNull()
    expect(container.querySelector('#prog .rp-transport')).not.toBeNull()
  })

  it('is not scaled to the design', () => {
    const { container } = solo('speed')
    const app = container.querySelector<HTMLElement>('.rp')!
    expect(app.style.zoom).toBe('')
    expect(app.style.height).toBe('')
  })

  it('sets the window title to "<panel name> · <group name>" and puts it back', () => {
    document.title = 'Before'
    const { unmount } = solo('speed')
    expect(document.title).toBe('Speed · Demo Production')
    unmount()
    expect(document.title).toBe('Before')
  })

  it('ignores the panels hidden on the main page', () => {
    localStorage.setItem('open-replay.replay.hiddenPanels', JSON.stringify(['speed']))
    expect(solo('speed').container.querySelector('.speed')).not.toBeNull()
  })

  it('starts on PGM, ignores the saved mode and saves nothing', () => {
    localStorage.setItem('open-replay.replay.view', 'prv')
    const { container } = solo('speed')
    expect(within(container.querySelector<HTMLElement>('.rp-vseg')!).getByRole('button', { name: 'PGM' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'PRV' }))
    expect(localStorage.getItem('open-replay.replay.view')).toBe('prv')
  })
})

describe('the header switch of a popped-out window', () => {
  const speeds = () => {
    const pgm = fakeReplayClient(makeView({ motion: { live: false, speed: 1 } }))
    const b = fakeReplayClient(makeView({ motion: { live: false, speed: 0 } }))
    return { pgm, b }
  }

  it('picks the screen the keys drive (Screens panel)', () => {
    const { pgm, b } = speeds()
    render(<ReplayPage title="G" client={pgm.client} clientB={b.client} prvClip programUrl="p" previewUrl="v" panel="screens" />)
    fireEvent.keyDown(window, { key: ' ' })
    expect(pgm.send).toHaveBeenCalledWith({ cmd: 'pause' })
    expect(b.send).not.toHaveBeenCalled()
    pgm.send.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'PRV' }))
    fireEvent.keyDown(window, { key: ' ' })
    expect(b.send).toHaveBeenCalled()
    expect(pgm.send).not.toHaveBeenCalled()
  })

  it('picks the screen the fader shows and drives (Speed panel)', () => {
    const { pgm, b } = speeds()
    const { container } = render(<ReplayPage title="G" client={pgm.client} clientB={b.client} prvClip programUrl="p" previewUrl="v" panel="speed" />)
    const onPgm = container.querySelector('#spdV')!.textContent
    fireEvent.click(screen.getByRole('button', { name: 'PRV' }))
    expect(screen.getByRole('button', { name: 'PRV' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'PGM' }).getAttribute('aria-pressed')).toBe('false')
    expect(container.querySelector('#spdV')!.textContent).not.toBe(onPgm)
    fireEvent.click(screen.getByRole('button', { name: 'PGM' }))
    expect(container.querySelector('#spdV')!.textContent).toBe(onPgm)
  })
})
describe('the pop-out arrows', () => {
  const main = (extra: Partial<Parameters<typeof ReplayPage>[0]> = {}) =>
    render(
      <ReplayPage title="G" client={fakeReplayClient().client} programUrl="p" previewUrl="v" session={{ groupId: 'g 1', srtUri: null, outputName: 'o', onStatus: () => {} }} {...extra} />,
    )
  const SIZES: Record<PanelId, [string, string, string]> = {
    screens: ['Screens', 'viewer', 'width=960,height=600'],
    speed: ['Speed', 'speed', 'width=180,height=560'],
    clip: ['Replay and clip', 'clip', 'width=820,height=260'],
    cameras: ['Cameras', 'cameras', 'width=960,height=280'],
    library: ['Clips and playlist', 'library', 'width=560,height=780'],
    output: ['Output', 'output', 'width=560,height=260'],
  }

  it('every segment has an arrow with its tooltip, also when its panel is hidden', () => {
    localStorage.setItem('open-replay.replay.hiddenPanels', JSON.stringify(['cameras']))
    main()
    for (const p of PANELS) expect(screen.getByTitle(`Open ${SIZES[p][0]} in its own window`)).toBeTruthy()
  })

  it.each(PANELS)('%s: opens the named window at its size and hides the panel', (p) => {
    const win = { focus: vi.fn() }
    const open = vi.fn().mockReturnValue(win)
    vi.stubGlobal('open', open)
    const { container } = main()
    fireEvent.click(screen.getByTitle(`Open ${SIZES[p][0]} in its own window`))
    const [url, name, features] = open.mock.calls[0] as string[]
    expect(url!.endsWith(`#/replay/g%201/${SIZES[p][1]}`)).toBe(true)
    expect(name).toBe(`or-g 1-${p}`)
    expect(features).toBe(`popup,${SIZES[p][2]}`)
    expect(win.focus).toHaveBeenCalled()
    expect(container.querySelector(SEL[p])).toBeNull()
    expect(JSON.parse(localStorage.getItem('open-replay.replay.hiddenPanels')!)).toContain(p)
  })

  it('a panel already hidden stays hidden when its window is opened again', () => {
    vi.stubGlobal('open', vi.fn().mockReturnValue({ focus: vi.fn() }))
    const { container } = main()
    const arrow = screen.getByTitle('Open Speed in its own window')
    fireEvent.click(arrow)
    fireEvent.click(arrow)
    expect(container.querySelector('.speed')).toBeNull()
  })

  it('a blocked window shows the toast and leaves the panel shown', () => {
    vi.stubGlobal('open', vi.fn().mockReturnValue(null))
    const { container } = main()
    fireEvent.click(screen.getByTitle('Open Speed in its own window'))
    expect(screen.getByText('The browser blocked the new window. Allow popups for this page.')).toBeTruthy()
    expect(container.querySelector('.speed')).not.toBeNull()
    expect(localStorage.getItem('open-replay.replay.hiddenPanels')).toBeNull()
  })

  it('a popped-out window has no strip, so no arrows', () => {
    solo('speed')
    expect(screen.queryByTitle(/in its own window/)).toBeNull()
  })
})

describe('a popped-out panel and the strip', () => {
  it('does not move the shared strip on opening: only the main window does', async () => {
    const onStrip = vi.fn(() => Promise.resolve({}))
    render(<ReplayPage title="G" client={fakeReplayClient().client} programUrl="p" previewUrl="v" panel="cameras" onStrip={onStrip} />)
    await act(async () => {})
    expect(onStrip).not.toHaveBeenCalled()
  })
})
