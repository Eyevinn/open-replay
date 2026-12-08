import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplayPage } from './ReplayPage'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient } from './testView'
import { reloadHideMenu } from './hideMenu'
import { PANELS, type PanelId } from './panelsLogic'

vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
class FakeResizeObserver {
  observe() {}
  disconnect() {}
}
beforeEach(() => {
  localStorage.clear()
  reloadHideMenu()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const KEY = 'open-replay.replay.hiddenPanels'
const page = () => render(<ReplayPage title="G" client={fakeReplayClient().client} programUrl="http://api.test/pgm" previewUrl="http://api.test/prv" />)
const has = (c: HTMLElement, sel: string) => c.querySelector(sel) !== null
const SEL: Record<PanelId, string> = { screens: '#viewer', speed: '.speed', clip: '.a-snab', cameras: '.a-ang', library: '.a-pl', output: '.a-ut' }

describe('the panels of the replay page', () => {
  it('shows all six by default, with today\'s grid', () => {
    const { container } = page()
    for (const p of PANELS) expect(has(container, SEL[p]), p).toBe(true)
    const main = container.querySelector('main')!
    expect(main.style.getPropertyValue('--rp-areas')).toBe('"top pl" "snab pl" "ang ut"')
    expect(container.querySelector('.a-top .speed')).not.toBeNull()
  })

  it('applies the hidden set read from storage before render', () => {
    localStorage.setItem(KEY, JSON.stringify(['clip', 'library']))
    const { container } = page()
    expect(has(container, '.a-snab')).toBe(false)
    expect(has(container, '.a-pl')).toBe(false)
    expect(has(container, '.a-ang')).toBe(true)
    expect(has(container, '.a-ut')).toBe(true)
    const main = container.querySelector('main')!
    expect(main.style.getPropertyValue('--rp-areas')).toBe('"top ut" "ang ut"')
    expect(main.style.getPropertyValue('--rp-rows')).toBe('auto 1fr')
  })

  it('with Screens hidden, #viewer is gone, the timeline and transport stay and Speed is a column of its own', () => {
    localStorage.setItem(KEY, JSON.stringify(['screens']))
    const { container } = page()
    expect(has(container, '#viewer')).toBe(false)
    expect(has(container, '#vid')).toBe(false)
    expect(has(container, '.rp-scrub')).toBe(true)
    expect(container.querySelector('#prog .rp-transport')).not.toBeNull() // and the timeline above
    const speed = container.querySelector('.speed')!
    expect(speed.classList.contains('a-spd')).toBe(true)
    expect(speed.parentElement!.tagName).toBe('MAIN')
    const main = container.querySelector('main')!
    expect(main.style.getPropertyValue('--rp-cols')).toBe('60px minmax(0,1.58fr) minmax(0,1fr)')
    expect(main.style.getPropertyValue('--rp-areas')).toBe('"spd top pl" "spd snab pl" "spd ang ut"')
  })

  it('with everything hidden only the timeline and transport remain', () => {
    localStorage.setItem(KEY, JSON.stringify(PANELS))
    const { container } = page()
    for (const p of PANELS) expect(has(container, SEL[p]), p).toBe(false)
    expect(has(container, '#prog .rp-scrub')).toBe(true)
    expect(has(container, '#prog .rp-transport')).toBe(true)
    expect(container.querySelector('main')!.style.getPropertyValue('--rp-areas')).toBe('"top"')
  })

  it('still renders with all panels when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const { container } = page()
    for (const p of PANELS) expect(has(container, SEL[p]), p).toBe(true)
  })
})

describe('the panel strip', () => {
  it('has Marks off by default, also with an older saved choice, and keeps it after a remount', () => {
    localStorage.setItem(KEY, JSON.stringify(['clip']))
    const first = page()
    expect(label('Marks').getAttribute('aria-pressed')).toBe('false')
    expect(label('Marks').getAttribute('title')).toBe('Show the Marks tab on this page')
    fireEvent.click(label('Marks'))
    expect(label('Marks').getAttribute('aria-pressed')).toBe('true')
    expect(label('Marks').getAttribute('title')).toBe('Hide the Marks tab on this page')
    first.unmount()
    page()
    expect(label('Marks').getAttribute('aria-pressed')).toBe('true')
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(['clip'])
  })
  const label = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.rp-strip button')].find((b) => b.textContent === name)!
  it('has the eight labels in order, Hide menu last, none with a badge on the layout button', () => {
    const { container } = page()
    expect([...container.querySelectorAll('.rp-strip button')].map((b) => b.textContent)).toEqual(['Screens', 'Speed', 'Clip', 'Cameras', 'Library', 'Output', 'Marks', 'Hide menu'])
    expect(container.querySelector('.rp-layout-btn')!.textContent).toBe('')
  })
  it('has Hide menu off by default, with a pressed state and a tooltip that follow the click, and no pop-out button', () => {
    page()
    expect(label('Hide menu').getAttribute('aria-pressed')).toBe('false')
    expect(label('Hide menu').getAttribute('title')).toBe('Hide the menu')
    fireEvent.click(label('Hide menu'))
    expect(label('Hide menu').getAttribute('aria-pressed')).toBe('true')
    expect(label('Hide menu').getAttribute('title')).toBe('Show the menu')
    expect(localStorage.getItem('open-replay.replay.hideMenu')).toBe('1')
    expect(label('Hide menu').nextElementSibling).toBeNull()
  })
  it('keeps the strip buttons out of the tab order while closed', () => {
    const { container } = page()
    const btns = () => [...container.querySelectorAll<HTMLButtonElement>('.rp-strip button')]
    expect(btns().every((b) => b.tabIndex === -1)).toBe(true)
    fireEvent.click(container.querySelector('.rp-layout-btn')!)
    expect(btns().every((b) => b.tabIndex === 0)).toBe(true)
    expect(container.querySelector('.rp-layout-btn')!.getAttribute('title')).toBe('Hide the panel buttons')
  })
  it('hides and shows a panel on a click, follows with aria-pressed, and keeps it after a remount', () => {
    const first = page()
    fireEvent.click(label('Cameras'))
    expect(has(first.container, '.a-ang')).toBe(false)
    expect(label('Cameras').getAttribute('aria-pressed')).toBe('false')
    expect(label('Cameras').getAttribute('title')).toBe('Show Cameras on this page')
    first.unmount()
    const second = page()
    expect(has(second.container, '.a-ang')).toBe(false)
    expect(label('Cameras').getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(label('Cameras'))
    expect(has(second.container, '.a-ang')).toBe(true)
    expect(label('Cameras').getAttribute('aria-pressed')).toBe('true')
  })
})
