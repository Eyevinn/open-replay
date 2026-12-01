import { describe, expect, it } from 'vitest'
import { barWin, clockAt, percentOf, timeAt } from './timelineMath'

const MIN = 60_000
const live = 60 * MIN // an hour recorded

describe('barWin', () => {
  it('10 min at live: start is the end minus 10 min', () => {
    const [a, b] = barWin({ liveMs: live, tMs: live, winS: 600 })
    expect(b).toBe(live)
    expect(b - a).toBe(10 * MIN)
  })
  it('All shows the whole recording', () => {
    expect(barWin({ liveMs: live, tMs: live, winS: 0 })).toEqual([0, live])
  })
  it('a recording shorter than the window shows all of it', () => {
    expect(barWin({ liveMs: 5 * MIN, tMs: 5 * MIN, winS: 600 })).toEqual([0, 5 * MIN])
  })
  it('keeps the window while the playhead is right of the left 5 %', () => {
    const [a] = barWin({ liveMs: live, tMs: live - 10 * MIN + 0.06 * 10 * MIN, winS: 600 })
    expect(a).toBe(live - 10 * MIN)
  })
  it('follows the playhead 10 % in when it goes back past the left part, and the end is earlier than live', () => {
    const t = 30 * MIN
    const [a, b] = barWin({ liveMs: live, tMs: t, winS: 600 })
    expect(a).toBe(t - 0.1 * 10 * MIN)
    expect(b).toBe(a + 10 * MIN)
    expect(b).toBeLessThan(live)
  })
  it('never starts before the recording', () => {
    expect(barWin({ liveMs: live, tMs: 0, winS: 600 })[0]).toBe(0)
  })
  it('an open clip: In - 3 s to the later of Out + 3 s and end + 0.5 s, capped at live', () => {
    const clip = { inMs: 100_000, outMs: 110_000, endMs: 120_000 }
    expect(barWin({ liveMs: live, tMs: 0, winS: 600, clip })).toEqual([97_000, 120_500])
    expect(barWin({ liveMs: 110_000, tMs: 0, winS: 600, clip })[1]).toBe(110_000)
    expect(barWin({ liveMs: live, tMs: 0, winS: 600, clip: { inMs: 1000, outMs: 2000, endMs: 2000 } })[0]).toBe(0)
  })
  it('a playlist entry: In to the later of Out and end, capped at live', () => {
    expect(barWin({ liveMs: live, tMs: 0, winS: 600, entry: { inMs: 100_000, outMs: 110_000, endMs: 112_000 } })).toEqual([100_000, 112_000])
  })
})

describe('percentOf, timeAt, clockAt', () => {
  it('clamps the playhead to the bar and rounds to three decimals', () => {
    expect(percentOf(-5, [0, 100])).toBe(0)
    expect(percentOf(500, [0, 100])).toBe(100)
    expect(percentOf(1, [0, 3])).toBe(33.333)
    expect(percentOf(1, [5, 5])).toBe(0)
  })
  it('maps a pointer linearly over the width, clamped', () => {
    expect(timeAt(150, 100, 200, [0, 1000])).toBe(250)
    expect(timeAt(0, 100, 200, [0, 1000])).toBe(0)
    expect(timeAt(900, 100, 200, [0, 1000])).toBe(1000)
  })
  it('reads the clock from the start UTC, without frames', () => {
    expect(clockAt('2026-01-01T12:00:00.000Z', 90_000)).toBe('12:01:30')
    expect(clockAt(null, 0)).toBe('--:--:--')
  })
})
