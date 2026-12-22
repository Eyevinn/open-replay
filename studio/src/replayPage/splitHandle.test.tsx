import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplayPage } from './ReplayPage'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient } from './testView'
import { reloadHideMenu } from './hideMenu'
import { DEFAULT_SHARE } from './splitLogic'

vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))
class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

// jsdom measures nothing: give the page the sizes of a 1440 wide window. `main` is 1396 wide (padding 0 in jsdom), so the
// room is 1384; the left column is `left` px; each transport button is `button` px wide.
const sizes = { left: 800, button: 10, tab: 0 }
const ROOM = 1396 - 12
const KEY = 'open-replay.replay.split'
const HIDDEN = 'open-replay.replay.hiddenPanels'
const stub = (prop: string, pick: (el: HTMLElement) => number) =>
  vi.spyOn(HTMLElement.prototype, prop as 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return pick(this)
  })

beforeEach(() => {
  localStorage.clear()
  reloadHideMenu()
  sizes.left = 800
  sizes.button = 10
  sizes.tab = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  stub('clientWidth', (el) => (el.tagName === 'MAIN' ? 1396 : el.classList.contains('rp-transport') ? 700 : el.classList.contains('tabs') ? 300 : 0))
  stub('offsetWidth', (el) => (el.classList.contains('a-top') ? sizes.left : el.parentElement?.classList.contains('rp-transport') ? sizes.button : el.parentElement?.classList.contains('tabs') ? sizes.tab : el.classList.contains('a-pl') ? 340 : 0))
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
})

const page = (panel?: 'library') => render(<ReplayPage title="G" client={fakeReplayClient().client} programUrl="http://api.test/pgm" previewUrl="http://api.test/prv" panel={panel} />)
const handle = (c: HTMLElement) => c.querySelector<HTMLElement>('[role="separator"]')
const cols = (c: HTMLElement) => c.querySelector('main')!.style.getPropertyValue('--rp-cols')
const saved = () => localStorage.getItem(KEY)
const fr = (cols: string) => Array.from(cols.matchAll(/([\d.]+)fr/g)).map((m) => parseFloat(m[1]!))

describe('the handle: when it shows', () => {
  it('is a focusable vertical separator with every panel shown', () => {
    const h = handle(page().container)!
    expect(h.getAttribute('aria-orientation')).toBe('vertical')
    expect(h.tabIndex).toBe(0)
  })
  it.each([
    ['Library hidden', ['library']],
    ['Output hidden', ['output']],
    ['Clip hidden', ['clip']],
    ['Cameras hidden', ['cameras']],
    ['Screens hidden with Speed showing (Speed column)', ['screens']],
  ])('%s: it shows', (_n, hidden) => {
    localStorage.setItem(HIDDEN, JSON.stringify(hidden))
    expect(handle(page().container)).not.toBeNull()
  })
  it('Library and Output both hidden: no handle, one column, and the saved split is kept', () => {
    localStorage.setItem(KEY, '0.7')
    localStorage.setItem(HIDDEN, JSON.stringify(['library', 'output']))
    const { container } = page()
    expect(handle(container)).toBeNull()
    expect(cols(container)).toBe('minmax(0,1fr)')
    expect(saved()).toBe('0.7')
  })
  it('a popped-out window has none, and does not use the saved split', () => {
    localStorage.setItem(KEY, '0.7')
    const { container } = page('library')
    expect(handle(container)).toBeNull()
    expect(saved()).toBe('0.7')
  })
  it('phone width has none, and the saved split is kept but not used', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 })
    localStorage.setItem(KEY, '0.7')
    const { container } = page()
    expect(handle(container)).toBeNull()
    expect(cols(container)).toBe('minmax(0,1.58fr) minmax(0,1fr)')
    expect(saved()).toBe('0.7')
  })
})

describe('the saved split lays out the columns', () => {
  it('without one, the default', () => {
    const { container } = page()
    expect(cols(container)).toBe('minmax(0,1.58fr) minmax(0,1fr)')
    expect(container.querySelector('main')!.hasAttribute('data-split')).toBe(false)
  })
  it('after a reload the saved share is used, and the page says the split is not the default', () => {
    localStorage.setItem(KEY, '0.6')
    const { container } = page()
    expect(cols(container)).toBe('minmax(0,60fr) minmax(0,40fr)')
    expect(container.querySelector('main')!.hasAttribute('data-split')).toBe(true)
  })
  it('with Screens hidden the 60 px Speed column stays outside it', () => {
    localStorage.setItem(KEY, '0.6')
    localStorage.setItem(HIDDEN, JSON.stringify(['screens']))
    expect(cols(page().container)).toBe('60px minmax(0,60fr) minmax(0,40fr)')
  })
  it('a share that no longer fits is shown at the stop and the saved value is not overwritten', () => {
    localStorage.setItem(KEY, '0.99')
    const { container } = page()
    const [l] = fr(cols(container))
    expect((l! / 100) * ROOM).toBeCloseTo(ROOM - 440, 0)
    expect(saved()).toBe('0.99')
  })
  it('hiding and showing a panel does not move the split or the saved value', () => {
    localStorage.setItem(KEY, '0.7')
    const { container, getByRole } = page()
    const before = cols(container)
    const strip = Array.from(container.querySelectorAll('button')).find((b) => /clip/i.test(b.getAttribute('aria-label') ?? b.textContent ?? '') && b.closest('.rp-head'))
    if (strip) fireEvent.click(strip)
    expect(cols(container)).toBe(before)
    expect(saved()).toBe('0.7')
    expect(getByRole('separator')).toBeTruthy()
  })
})

describe('the handle: keys and double-click', () => {
  it('ArrowRight and ArrowLeft move the left side 20 px and save the share', () => {
    const { container } = page()
    fireEvent.keyDown(handle(container)!, { key: 'ArrowRight' })
    expect(Number(saved())).toBeCloseTo(820 / ROOM, 6)
    expect(fr(cols(container))[0]).toBeCloseTo((820 / ROOM) * 100, 1)
    fireEvent.keyDown(handle(container)!, { key: 'ArrowLeft' })
    expect(Number(saved())).toBeCloseTo(780 / ROOM, 6)
  })
  it('stops at the right minimum', () => {
    sizes.left = ROOM - 440
    const { container } = page()
    fireEvent.keyDown(handle(container)!, { key: 'ArrowRight' })
    expect(Number(saved()) * ROOM).toBeCloseTo(ROOM - 440, 4)
  })
  it('stops at the right minimum the Library tab row needs, when that is over 440', () => {
    sizes.tab = 200 // three tabs and two gaps, plus 40 px (the panel's 340 less the row's 300) around them
    const { container } = page()
    // The tab row needs a backend-fed side panel to render: give the panel a row of the same shape instead.
    const row = document.createElement('div')
    row.className = 'tabs'
    row.innerHTML = '<button class="t"></button>'.repeat(3)
    container.querySelector('.a-pl')!.appendChild(row)
    const n = 3
    const need = 200 * n + 6 * (n - 1) + 40
    expect(need).toBeGreaterThan(440)
    sizes.left = ROOM - need
    fireEvent.keyDown(handle(container)!, { key: 'ArrowRight' })
    expect(Number(saved()) * ROOM).toBeCloseTo(ROOM - need, 4)
  })
  it('stops at the left minimum the transport row needs, not a fixed one', () => {
    sizes.button = 130 // the row: its buttons and gaps, plus 100 px (800 less the row's 700) around it: more than the 800 the left side has
    const { container } = page()
    const n = container.querySelectorAll('.rp-transport > *').length
    const need = 130 * n + 6 * (n - 1) + 100
    expect(need).toBeGreaterThan(820)
    fireEvent.keyDown(handle(container)!, { key: 'ArrowLeft' })
    expect(Number(saved()) * ROOM).toBeCloseTo(need, 4)
  })
  it('Home and a double-click go back to the default, and the default can widen the screens again', () => {
    localStorage.setItem(KEY, '0.7')
    const { container } = page()
    fireEvent.keyDown(handle(container)!, { key: 'Home' })
    expect(saved() ?? '').toBe('')
    expect(cols(container)).toBe('minmax(0,1.58fr) minmax(0,1fr)')
    expect(container.querySelector('main')!.hasAttribute('data-split')).toBe(false)
    fireEvent.keyDown(handle(container)!, { key: 'ArrowRight' })
    expect(saved()).not.toBeNull()
    fireEvent.doubleClick(handle(container)!)
    expect(saved() ?? '').toBe('')
    expect(DEFAULT_SHARE).toBeGreaterThan(0.6)
  })
  it('other keys do nothing', () => {
    const { container } = page()
    fireEvent.keyDown(handle(container)!, { key: 'ArrowUp' })
    expect(saved()).toBeNull()
  })
})

describe('the handle: dragging', () => {
  const move = (h: HTMLElement, x0: number, x1: number) => {
    fireEvent.pointerDown(h, { clientX: x0, button: 0, pointerId: 1 })
    fireEvent.pointerMove(h, { clientX: x1, pointerId: 1 })
  }
  it('moves the split live, divides the movement by the page zoom, and shows the label while dragging', () => {
    const { container } = page()
    container.querySelector<HTMLElement>('.rp')!.style.zoom = '0.5'
    const h = handle(container)!
    move(h, 500, 540) // 40 window px at zoom 0.5 = 80 design px
    expect(Number(saved())).toBeCloseTo(880 / ROOM, 6)
    expect(h.textContent).toMatch(/^\d+ \/ \d+$/)
    fireEvent.pointerUp(h, { pointerId: 1 })
    expect(h.textContent).toBe('')
  })
  it('past a stop the split stays at the stop and the line is amber', () => {
    const { container } = page()
    const h = handle(container)!
    move(h, 500, 5000)
    expect(Number(saved()) * ROOM).toBeCloseTo(ROOM - 440, 4)
    expect(h.classList.contains('stop')).toBe(true)
    move(h, 500, 520)
    fireEvent.pointerUp(h, { pointerId: 1 })
    expect(h.classList.contains('stop')).toBe(false)
  })
  it('takes the focus on a press without the keyboard highlight', () => {
    const { container } = page()
    const h = handle(container)!
    const focus = vi.spyOn(h, 'focus')
    fireEvent.pointerDown(h, { clientX: 400, button: 0, pointerId: 1 })
    expect(focus).toHaveBeenCalledWith({ preventScroll: true, focusVisible: false })
    fireEvent.pointerUp(h, { pointerId: 1 })
    fireEvent.keyDown(h, { key: 'ArrowRight' })
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true, focusVisible: true })
  })

  it('moves nothing without a pointer press first', () => {
    const { container } = page()
    fireEvent.pointerMove(handle(container)!, { clientX: 900 })
    expect(saved()).toBeNull()
  })
})

// The upper / lower handles (#257). `main` is 812 high, so the room is 800; the Cameras panel starts at 612 (the upper part
// is 600) and Output at 512 (the Library is 500). The viewer, the upper part's content, is `v.upper` high.
describe('the upper / lower handles', () => {
  const LEFT = 'open-replay.replay.split.left'
  const RIGHT = 'open-replay.replay.split.right'
  const v = { upper: 500, picture: 300, height: 812, phead: 30 }
  beforeEach(() => {
    Object.assign(v, { upper: 500, picture: 300, height: 812, phead: 30 })
    stub('clientHeight', (el) => (el.tagName === 'MAIN' ? v.height : 0))
    stub('offsetTop', (el) => (el.classList.contains('a-ang') ? 612 : el.classList.contains('a-ut') ? 512 : 0))
    stub('offsetHeight', (el) => (el.id === 'viewer' ? v.upper : el.id === 'vid' || el.id === 'vid2' ? v.picture : el.classList.contains('rp-mtr') ? (el.style.alignSelf === 'flex-start' ? 140 : v.picture) : el.classList.contains('phead') && el.closest('.a-ut') ? v.phead : 0))
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  })
  const left = (c: HTMLElement) => c.querySelector<HTMLElement>('[aria-label="Resize the upper and lower part"]')
  const right = (c: HTMLElement) => c.querySelector<HTMLElement>('[aria-label="Resize the Library and Output"]')
  const main = (c: HTMLElement) => c.querySelector('main')!
  const rows = (c: HTMLElement) => main(c).style.getPropertyValue('--rp-rows')
  const num = (key: string) => Number(localStorage.getItem(key)?.replace('~', ''))
  const drag = (h: HTMLElement, dy: number) => {
    fireEvent.pointerDown(h, { clientY: 400, button: 0, pointerId: 1 })
    fireEvent.pointerMove(h, { clientY: 400 + dy, pointerId: 1 })
  }

  it('both are focusable horizontal separators, and the default grid is left as it is', () => {
    const { container } = page()
    for (const h of [left(container)!, right(container)!]) {
      expect(h.getAttribute('aria-orientation')).toBe('horizontal')
      expect(h.tabIndex).toBe(0)
      expect(h.classList.contains('across')).toBe(true)
    }
    expect(left(container)!.style.top).toBe('600px')
    expect(right(container)!.style.top).toBe('500px')
    expect(rows(container)).toBe('auto auto 1fr')
    expect(main(container).hasAttribute('data-rows')).toBe(false)
  })

  it('Arrow Down and Up move the left one 20 px, save it, and hold the right side where it was', () => {
    const { container } = page()
    fireEvent.keyDown(left(container)!, { key: 'ArrowDown' })
    expect(num(LEFT)).toBeCloseTo(620 / 800, 6)
    expect(localStorage.getItem(RIGHT)).toBe(`~${500 / 800}`)
    expect(main(container).style.getPropertyValue('--rp-left')).toBe(String(620 / 800))
    expect(main(container).style.getPropertyValue('--rp-right')).toBe(String(500 / 800))
    expect(main(container).dataset.upper).toBe(String(620 / 800))
    expect(rows(container)).toBe('1fr')
    fireEvent.keyDown(left(container)!, { key: 'ArrowUp' })
    expect(num(LEFT)).toBeCloseTo(580 / 800, 6)
  })

  it('the right one moves on its own and leaves the left side as it was', () => {
    const { container } = page()
    fireEvent.keyDown(right(container)!, { key: 'ArrowDown' })
    expect(num(RIGHT)).toBeCloseTo(520 / 800, 6)
    expect(localStorage.getItem(LEFT)).toBeNull()
    expect(main(container).hasAttribute('data-upper')).toBe(false)
    fireEvent.keyDown(right(container)!, { key: 'ArrowUp' })
    expect(num(RIGHT)).toBeCloseTo(480 / 800, 6)
  })

  it('drag moves it, divided by the page zoom, with a label while dragging', () => {
    const { container } = page()
    container.querySelector<HTMLElement>('.rp')!.style.zoom = '0.5'
    const h = left(container)!
    drag(h, 20)
    expect(num(LEFT)).toBeCloseTo(640 / 800, 6)
    expect(h.textContent).toMatch(/^\d+ \/ \d+$/)
    fireEvent.pointerUp(h, { pointerId: 1 })
    expect(h.textContent).toBe('')
  })

  it('stops at one row of camera tiles below, and at the header of Output', () => {
    const { container } = page()
    drag(left(container)!, 5000)
    expect(num(LEFT) * 800).toBeCloseTo(800 - 115, 4) // no tiles to measure: a tile's own height
    expect(left(container)!.classList.contains('stop')).toBe(true)
    drag(right(container)!, 5000)
    expect(num(RIGHT) * 800).toBeCloseTo(800 - 30, 4)
  })

  it('upward: the screens can give up height, in Both down to what the meters need', () => {
    const { container } = page()
    container.querySelector<HTMLElement>('#viewer')!.style.display = ''
    const both = container.querySelector<HTMLElement>('#vid2')!
    both.style.display = ''
    container.querySelector<HTMLElement>('#vid')!.style.display = ''
    drag(left(container)!, -5000)
    expect(num(LEFT) * 800).toBeCloseTo(512 - (300 - 140), 4) // the upper part (content and gap) less what the screens give up
    container.querySelectorAll<HTMLElement>('.rp-mtr').forEach((m) => expect(m.style.alignSelf).toBe(''))
    both.style.display = 'none'
    stub('clientWidth', (el) => (el.tagName === 'MAIN' ? 1396 : el.id === 'viewer' ? 700 : 0))
    drag(left(container)!, -5000)
    expect(num(LEFT) * 800).toBeCloseTo(Math.ceil(512 - (300 - (460 * 9) / 16)), 4)
  })

  it('the Library stops at its rows that do not scroll plus a little of the list', () => {
    const { container } = page()
    drag(right(container)!, -5000)
    expect(num(RIGHT) * 800).toBeCloseTo(56, 4) // no tabs rendered without a library: only the list's minimum
  })

  it('Home and double-click go back to the default grid, dropping the position only held on the right', () => {
    const { container } = page()
    for (const reset of [() => fireEvent.keyDown(left(container)!, { key: 'Home' }), () => fireEvent.doubleClick(left(container)!)]) {
      fireEvent.keyDown(left(container)!, { key: 'ArrowDown' })
      reset()
      expect(localStorage.getItem(LEFT) ?? '').toBe('')
      expect(localStorage.getItem(RIGHT) ?? '').toBe('')
      expect(rows(container)).toBe('auto auto 1fr')
      expect(main(container).hasAttribute('data-rows')).toBe(false)
    }
  })

  it('a right position the operator set stays when the left one is reset, and the other way round', () => {
    const { container } = page()
    fireEvent.keyDown(right(container)!, { key: 'ArrowDown' })
    fireEvent.keyDown(left(container)!, { key: 'ArrowDown' })
    fireEvent.keyDown(left(container)!, { key: 'Home' })
    expect(num(RIGHT)).toBeCloseTo(520 / 800, 6)
    fireEvent.keyDown(left(container)!, { key: 'ArrowDown' })
    fireEvent.doubleClick(right(container)!)
    expect(localStorage.getItem(RIGHT) ?? '').toBe('')
    expect(main(container).style.getPropertyValue('--rp-right')).toBe(main(container).style.getPropertyValue('--rp-left'))
  })

  it('after a reload the saved positions are used', () => {
    localStorage.setItem(LEFT, '0.8')
    localStorage.setItem(RIGHT, '0.4')
    const { container } = page()
    expect(main(container).style.getPropertyValue('--rp-left')).toBe('0.8')
    expect(main(container).style.getPropertyValue('--rp-right')).toBe('0.4')
    expect(rows(container)).toBe('1fr')
  })

  it('a small window clamps what is shown and keeps what is saved', () => {
    v.height = 712 // room 700; the content of the upper part is 500 and a tile row 115
    localStorage.setItem(LEFT, '0.95')
    const { container } = page()
    expect(Number(main(container).style.getPropertyValue('--rp-left')) * 700).toBeCloseTo(700 - 115, 4)
    expect(localStorage.getItem(LEFT)).toBe('0.95')
  })

  it('a window too low for both minimums keeps the default layout', () => {
    v.height = 312
    localStorage.setItem(LEFT, '0.5')
    const { container } = page()
    expect(rows(container)).toBe('auto auto 1fr')
    expect(localStorage.getItem(LEFT)).toBe('0.5')
  })

  it.each([
    ['phone width', 600, undefined],
    ['a popped-out window', 1440, 'library' as const],
  ])('%s: no handle, the default layout, and the saved positions are kept', (_n, width, panel) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    localStorage.setItem(LEFT, '0.8')
    localStorage.setItem(RIGHT, '0.4')
    const { container } = page(panel)
    expect(left(container)).toBeNull()
    expect(right(container)).toBeNull()
    expect(main(container).hasAttribute('data-rows')).toBe(false)
    expect(localStorage.getItem(LEFT)).toBe('0.8')
    expect(localStorage.getItem(RIGHT)).toBe('0.4')
  })

  it.each([
    ['Cameras hidden', ['cameras'], false, true],
    ['Library hidden', ['library'], true, false],
    ['Output hidden', ['output'], true, false],
  ])('%s: only the side with both parts has a handle', (_n, hidden, l, r) => {
    localStorage.setItem(HIDDEN, JSON.stringify(hidden))
    const { container } = page()
    expect(left(container) !== null).toBe(l)
    expect(right(container) !== null).toBe(r)
  })
})
