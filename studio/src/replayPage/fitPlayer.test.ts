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
    <div class="a-top"><section id="prog"><div id="viewer"><div class="rp-vleft"></div><div id="vid"></div></div><div class="rp-scrub"></div><div class="rp-transport"></div></section></div>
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
    // (168.75 + 248) * 16 / 9 = 741 is over the room (700 - 64 = 636): the picture takes all of it.
    expect(q('#vid').style.width).toBe('636px')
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
