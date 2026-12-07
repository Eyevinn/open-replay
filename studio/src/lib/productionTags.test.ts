import { describe, expect, it } from 'vitest'
import type { Stream } from '../model'
import { formatSpan, neverTogether } from './productionTags'

const stream = (id: string, tags: Record<string, string>, label = id): Stream => ({ id, label, tags, format: '720p25', hasAudio: true, startedAt: 0, endedAt: null, lagMs: 0 })

describe('neverTogether', () => {
  const span = (startedAt: number, endedAt: number | null): Stream => ({ ...stream('x', {}), startedAt, endedAt })
  it('is true when a stream ended before another one started', () => {
    expect(neverTogether([span(0, 10_000), span(20_000, 30_000)])).toBe(true)
    expect(neverTogether([span(0, 10_000), span(20_000, null)])).toBe(true)
    expect(neverTogether([span(0, 10_000), span(10_000, null)])).toBe(true)
  })
  it('is false for streams that overlap, and for fewer than two', () => {
    expect(neverTogether([span(0, 100_000), span(40_000, 90_000)])).toBe(false)
    expect(neverTogether([span(0, 100_000), span(40_000, null)])).toBe(false)
    expect(neverTogether([span(0, 10_000)])).toBe(false)
    expect(neverTogether([])).toBe(false)
  })
  it('never rules out streams that are all still live, even when one starts ahead of this clock', () => {
    expect(neverTogether([span(0, null), span(60_000, null)])).toBe(false)
    expect(neverTogether([span(1_000_000, null), span(1_000_500, null)])).toBe(false)
  })
})

describe('formatSpan', () => {
  it('writes a span in the largest units that fit', () => {
    expect(formatSpan(45_000)).toBe('45 s')
    expect(formatSpan(750_000)).toBe('12 min 30 s')
    expect(formatSpan(720_000)).toBe('12 min')
    expect(formatSpan(7_500_000)).toBe('2 h 5 min')
  })
})
