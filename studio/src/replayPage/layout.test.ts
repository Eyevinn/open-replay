import { describe, expect, it } from 'vitest'
import { appHeightFor, bothScreenWidth, meterOffset, METER_WIDTH, SCREEN_GAP, zoomFor } from './layout'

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

describe('meterOffset', () => {
  it('centres the meter box and the picture as a pair', () => {
    // the design size: 551 wide picture in a 727 wide viewer, 96 wide meters: 40 px each side of the pair
    expect(meterOffset(727, 551, 96)).toBe(40)
  })
  it('is 0 when they do not fit', () => expect(meterOffset(600, 551, 96)).toBe(0))
})

describe('bothScreenWidth', () => {
  it('is (viewer - 86) / 2 at the design size: about 310 in a 705.6 px viewer (the meter box is 64 wide)', () => {
    expect(bothScreenWidth(705.6)).toBeCloseTo(309.8, 5)
    expect(Math.round(bothScreenWidth(705.6))).toBe(310)
  })
  it('leaves 16 px at the sides: meter box, two screens and the gap fill the rest', () => {
    const w = bothScreenWidth(800)
    expect(METER_WIDTH + 2 * w + SCREEN_GAP).toBe(800 - 16)
  })
  it('is never negative on a tiny viewer', () => expect(bothScreenWidth(0)).toBe(0))
  it('grows with a wider viewer', () => expect(bothScreenWidth(1000)).toBe(457))
})
