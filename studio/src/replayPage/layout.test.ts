import { describe, expect, it, vi } from 'vitest'
import { appHeightFor, bothScreenWidth, bothWidthFromHandle, SCREEN_GAP, shownScreen, soloPictureWidth, startSoloFit, zoomFor } from './layout'

describe('zoomFor', () => {
  it('is 1 at the design size', () => expect(zoomFor(1440, 880)).toBe(1))
  it('scales a laptop screen down as one piece', () => {
    expect(zoomFor(1280, 800)).toBeCloseTo(0.889, 3) // 1280 / 1440, not 800 / 880 = 0.909
  })
  it('stays 1 on a bigger window', () => expect(zoomFor(1920, 1080)).toBe(1))
  it('uses the height when that is the tighter side', () => expect(zoomFor(1440, 660)).toBeCloseTo(0.75, 5))
  it('is 1 at 700 px wide or less, whatever the height', () => {
    expect(zoomFor(700, 300)).toBe(1)
    expect(zoomFor(390, 844)).toBe(1)
    expect(zoomFor(701, 880)).toBeCloseTo(701 / 1440, 5)
  })
})

describe('appHeightFor', () => {
  it('divides the window height by the zoom so the zoomed page fills it', () => {
    expect(appHeightFor(880, 1)).toBe(880)
    expect(appHeightFor(800, 1280 / 1440)).toBeCloseTo(900, 5)
    expect(appHeightFor(800, 1280 / 1440) * (1280 / 1440)).toBeCloseTo(800, 5)
  })
})

describe('bothWidthFromHandle', () => {
  it('is capped at bothScreenWidth, however far down the handle is', () => expect(bothWidthFromHandle(700, 900)).toBe(bothScreenWidth(700)))
  it('is 16:9 of the height above the handle when that is narrower, so it shrinks with it', () => {
    expect(bothWidthFromHandle(700, 135)).toBe(240)
    expect(bothWidthFromHandle(700, 90)).toBe(160)
  })
  it('is never negative', () => expect(bothWidthFromHandle(700, -40)).toBe(0))
})

describe('bothScreenWidth', () => {
  it('is (viewer - 118) / 2 at the design size: about 294 in a 705.6 px viewer', () => {
    expect(bothScreenWidth(705.6)).toBeCloseTo(293.8, 5)
    expect(Math.round(bothScreenWidth(705.6))).toBe(294)
  })
  it('leaves 16 px at the sides: meter box, two screens and the gap fill the rest', () => {
    const w = bothScreenWidth(800)
    expect(96 + 2 * w + SCREEN_GAP).toBe(800 - 16)
  })
  it('is never negative on a tiny viewer', () => expect(bothScreenWidth(0)).toBe(0))
  it('grows with a wider viewer', () => expect(bothScreenWidth(1000)).toBe(441))
})

describe('soloPictureWidth (#47)', () => {
  it('Both at 960 x 600: the width allows (960-40-2-118)/2 = 400 but the height allows less', () => {
    // viewer 876 wide, 330 px left for the pictures: 330 * 16/9 = 586 > 379, so the width rules
    expect(soloPictureWidth(876, 330, true)).toBe(Math.floor(bothScreenWidth(876)))
  })
  it('is held down by the height when the window is wide and short', () => {
    expect(soloPictureWidth(1800, 200, true)).toBe(355) // 200 * 16 / 9
  })
  it('one screen leaves room for the meter box', () => {
    expect(soloPictureWidth(700, 1000, false)).toBe(604)
  })
  it('never goes negative', () => {
    expect(soloPictureWidth(50, 100, true)).toBe(0)
    expect(soloPictureWidth(500, -20, false)).toBe(0)
  })
})

describe('startSoloFit (#47)', () => {
  it('sizes both screens to the window, leaving the height the timeline and transport need', async () => {
    document.body.innerHTML = `<div class="rp"><main><section id="prog"><div id="viewer"><div id="vid2"></div><div id="vid"></div></div><div class="rp-scrub"></div><div class="rp-transport"></div></section></main></div>`
    const q = (s: string) => document.querySelector<HTMLElement>(s)!
    const def = (el: HTMLElement, p: string, v: number) => Object.defineProperty(el, p, { configurable: true, value: v })
    def(q('#prog'), 'clientHeight', 420)
    def(q('#viewer'), 'clientWidth', 900)
    def(q('.rp-scrub'), 'offsetHeight', 60)
    def(q('.rp-transport'), 'offsetHeight', 60)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => (f(), 0))
    const stop = startSoloFit(q('.rp'))
    // 420 - 120 = 300 px for the pictures: 300 * 16/9 = 533 wide at most; the width allows (900-118)/2 = 391
    expect(q('#vid').style.width).toBe('391px')
    expect(q('#vid2').style.width).toBe('391px')
    def(q('#prog'), 'clientHeight', 240) // a shorter window: 120 px left, 213 wide
    window.dispatchEvent(new Event('resize'))
    expect(q('#vid').style.width).toBe('213px')
    stop()
  })
})

describe('shownScreen', () => {
  const page = (pgmHidden: boolean, prvHidden: boolean) => {
    const app = document.createElement('div')
    app.innerHTML = `<div id="vid2"${prvHidden ? ' style="display: none"' : ''}></div><div id="vid"${pgmHidden ? ' style="display: none"' : ''}></div>`
    return app
  }
  it('finds both screens in Both', () => {
    const app = page(false, false)
    expect(shownScreen(app, '#vid')).not.toBeNull()
    expect(shownScreen(app, '#vid2')).not.toBeNull()
  })
  it('does not count a hidden screen, so PGM or PRV alone is fitted as one screen', () => {
    expect(shownScreen(page(false, true), '#vid2')).toBeNull()
    expect(shownScreen(page(false, true), '#vid')).not.toBeNull()
    expect(shownScreen(page(true, false), '#vid')).toBeNull()
    expect(shownScreen(page(true, false), '#vid2')).not.toBeNull()
  })
})
