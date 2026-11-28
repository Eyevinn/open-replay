import { describe, expect, it } from 'vitest'
import { appHeightFor, zoomFor } from './layout'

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
