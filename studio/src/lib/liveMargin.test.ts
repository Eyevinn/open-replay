import { describe, expect, it } from 'vitest'
import { parseLiveMargin } from './liveMargin'

describe('parseLiveMargin', () => {
  it('takes whole milliseconds from 0 to 10000', () => {
    expect(parseLiveMargin('2000')).toBe(2000)
    expect(parseLiveMargin(' 800 ')).toBe(800)
    expect(parseLiveMargin('0')).toBe(0)
    expect(parseLiveMargin('10000')).toBe(10000)
  })
  it('refuses the rest', () => {
    for (const bad of ['', 'abc', '-1', '1.5', '10001', '1e3']) expect(parseLiveMargin(bad)).toBeNull()
  })
})
