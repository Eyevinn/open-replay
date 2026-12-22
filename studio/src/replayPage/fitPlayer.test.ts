import { afterEach, describe, expect, it, vi } from 'vitest'
import { lowestLeft, startFit } from './layout'

// jsdom has no layout: every element reports the rect (and sizes) the test gives it.
const rect = (el: Element, r: { bottom: number; width?: number; height?: number }) => {
  const { bottom, width = 100, height = 100 } = r
  el.getBoundingClientRect = () => ({ bottom, width, height, top: bottom - height, left: 0, right: width, x: 0, y: bottom - height, toJSON() {} }) as DOMRect
}
const size = (el: HTMLElement, p: 'clientWidth' | 'offsetWidth', v: number) => Object.defineProperty(el, p, { configurable: true, value: v })

function page(withAngles: boolean, withClip = false) {
  document.body.innerHTML = `<div class="rp"><main>
    <div class="a-top"><section id="prog"><div id="viewer"><div id="vid"></div></div><div class="rp-scrub"></div><div class="rp-transport"></div></section></div>
    ${withClip ? '<section class="a-snab"><div id="lastC"></div></section>' : ''}
    ${withAngles ? '<section class="a-ang"><div id="angles"></div></section>' : ''}
    <section class="a-ut"><div></div></section></main></div>`
  const q = (s: string) => document.querySelector<HTMLElement>(s)!
  size(q('#viewer'), 'clientWidth', 700)
  size(q('#vid'), 'offsetWidth', 300)
  // The picture is 16:9 of its inline width; the viewer is as tall as it.
  const tall = () => {
    const w = parseFloat(q('#vid').style.width) || 300
    rect(q('#vid'), { bottom: 100, width: w, height: (w * 9) / 16 })
  }
  tall()
  q('#vid').style.cssText = ''
  return { q, tall }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('fitPlayer without the Cameras panel', () => {
  it('lowestLeft: Cameras, else Clip, else the top row', () => {
    page(true, true)
    expect(lowestLeft(document).panel.className).toBe('a-ang')
    page(false, true)
    expect(lowestLeft(document).panel.className).toBe('a-snab')
    page(false)
    const low = lowestLeft(document)
    expect(low.panel.className).toBe('a-top')
    expect(low.content.className).toBe('rp-transport')
  })

  it('sizes the picture to the room left below the transport with .a-ang absent', () => {
    vi.useFakeTimers()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => f())
    const { q } = page(false)
    expect(document.querySelector('.a-ang')).toBeNull()
    rect(q('main'), { bottom: 880 })
    rect(q('.a-top'), { bottom: 864 }) // the top row runs to the bottom of the page
    rect(q('.rp-transport'), { bottom: 600 }) // its content ends at 600: 248 px are free after the 16 px margin
    rect(q('.a-ut > div'), { bottom: 500 })
    rect(q('#vid'), { bottom: 400, width: 300, height: 168.75 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 880 })
    const stop = startFit(q('.rp'))
    // (168.75 + 248) * 16 / 9 = 741 is over the room (700 - 96 = 604): the picture takes all of it.
    expect(q('#vid').style.width).toBe('604px')
    stop()
  })

  it('fits nothing when the screens are hidden', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => f())
    document.body.innerHTML = '<div class="rp"><main><div class="a-top"><section id="prog"><div class="rp-scrub"></div><div class="rp-transport"></div></section></div></main></div>'
    const stop = startFit(document.querySelector<HTMLElement>('.rp')!)
    expect(document.querySelector('#vid')).toBeNull()
    stop()
  })
})

// The upper / lower splits (#257). `main` is 800 px high and ends at 880, the upper part takes 300 and the picture is 300 wide.
describe('fitPlayer with an upper / lower split', () => {
  const tall = (el: HTMLElement, p: 'offsetHeight' | 'offsetTop' | 'clientHeight', v: number) => Object.defineProperty(el, p, { configurable: true, value: v })

  function fit(o: { upper?: number; both?: boolean; tilesH: number; utContent: number; utGrows?: boolean; split?: boolean; minHeight?: string; running?: boolean }) {
    vi.useFakeTimers()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => f())
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 880 })
    document.body.innerHTML = `<style>main{grid-template-columns:700px 600px}</style><div class="rp"><main data-rows ${o.split ? 'data-split' : ''} ${o.upper === undefined ? '' : `data-upper="${o.upper}"`}>
      <div class="a-top"><section id="prog"><div id="viewer"><div id="vid"></div>${o.both ? '<div id="vid2"></div>' : ''}</div></section></div>
      <section class="a-ang"><div id="angles"></div></section>
      <section class="a-ut"><div ${o.utGrows ? 'style="flex-grow:1"' : ''}></div></section></main></div>`
    const q = (s: string) => document.querySelector<HTMLElement>(s)!
    size(q('#viewer'), 'clientWidth', 700)
    tall(q('main'), 'clientHeight', 800)
    tall(q('#viewer'), 'offsetHeight', 300)
    tall(q('#viewer'), 'offsetTop', 0)
    tall(q('#angles'), 'offsetHeight', o.tilesH)
    rect(q('main'), { bottom: 880 })
    rect(q('.a-ang'), { bottom: 700, height: 215 }) // top at 485
    rect(q('#angles'), { bottom: 500 })
    // Output as the right handle left it: its top at 200.
    rect(q('.a-ut'), { bottom: 880, height: 680 })
    rect(q('.a-ut > div'), { bottom: 200 + o.utContent })
    rect(q('#viewer'), { bottom: 250, height: 168.75 })
    rect(q('#vid'), { bottom: 250, width: 300, height: 168.75 })
    if (o.minHeight) q('#viewer').style.minHeight = o.minHeight
    const stop = startFit(q('.rp'))
    if (!o.running) stop()
    return { q, stop }
  }

  it('grows the one screen up to the left handle', () => {
    const { q } = fit({ upper: 0.7, tilesH: 100, utContent: 665 })
    expect(q('#vid').style.width).toBe('604px') // the room (700 - 96)
  })

  // In Both the viewer is 168.75 px high and the upper part has nothing else measured: the height above the handle is
  // (800 - 12) * upper - 300 more than that.
  it('in Both, sizes both screens to the height above the left handle, and keeps the column width', () => {
    // At 0.5 the height allows 467 px a screen: over half the viewer, so they stop there.
    expect(fit({ upper: 0.5, both: true, tilesH: 472, utContent: 100 }).q('#vid').style.width).toBe('291px')
    const low = fit({ upper: 0.3, both: true, tilesH: 472, utContent: 100 }).q
    const narrow = ((168.75 + 788 * 0.3 - 300) * 16) / 9
    expect(parseFloat(low('#vid').style.width)).toBeCloseTo(narrow, 3)
    expect(low('#vid2').style.width).toBe(low('#vid').style.width)
    expect(parseFloat(low('#viewer').style.minHeight)).toBeCloseTo((narrow * 9) / 16, 3)
    expect(low('main').style.gridTemplateColumns).toBe('')
  })

  it('in Both without a dragged left handle, the screens are half the viewer as before', () => {
    const { q } = fit({ both: true, tilesH: 472, utContent: 100 })
    expect(q('#vid').style.width).toBe('291px')
    expect(q('#vid2').style.width).toBe('291px')
    expect(parseFloat(q('#viewer').style.minHeight)).toBeCloseTo((291 * 9) / 16, 2)
  })

  // The column handle has been dragged (`data-split`), so nothing else rewrites the height the widening left behind.
  it('in Both with both handles dragged, drops an earlier viewer height when the screens are capped at half the viewer', () => {
    const { q } = fit({ upper: 0.7, split: true, minHeight: '400px', both: true, tilesH: 472, utContent: 100 })
    expect(q('#vid').style.width).toBe('291px')
    expect(parseFloat(q('#viewer').style.minHeight)).toBeCloseTo((291 * 9) / 16, 2)
  })

  it('with the left handle dragged, follows a switch between Both, PRV and PGM', async () => {
    const { q, stop } = fit({ upper: 0.3, both: true, tilesH: 472, utContent: 100, running: true })
    rect(q('#vid2'), { bottom: 250, width: 300, height: 168.75 })
    const narrow = ((168.75 + 788 * 0.3 - 300) * 16) / 9
    const show = async (view: 'both' | 'prv' | 'pgm') => {
      q('#vid').style.display = view === 'prv' ? 'none' : ''
      q('#vid2').style.display = view === 'pgm' ? 'none' : ''
      q('#viewer').dataset.view = view
      await Promise.resolve() // the MutationObserver reports in a microtask
    }
    await show('prv')
    expect(q('#vid2').style.width).toBe('460px') // alone: never narrower than 460
    expect(q('#viewer').style.minHeight).toBe('')
    await show('pgm')
    expect(q('#vid').style.width).toBe('460px')
    await show('both')
    expect(parseFloat(q('#vid').style.width)).toBeCloseTo(narrow, 3)
    expect(q('#vid2').style.width).toBe(q('#vid').style.width)
    expect(parseFloat(q('#viewer').style.minHeight)).toBeCloseTo((narrow * 9) / 16, 3)
    stop()
  })

  it('leaves the left side as it was when only the right handle is dragged', () => {
    // The default layout would have Output end at the 16 px margin (392 + 472 = 864): no room to grow.
    const { q } = fit({ tilesH: 100, utContent: 472 })
    expect(q('#vid').style.width).toBe('460px')
  })

  it('does the same with an export queue that fills the Output panel', () => {
    const { q } = fit({ tilesH: 100, utContent: 100, utGrows: true })
    expect(q('#vid').style.width).toBe('460px')
  })
})
