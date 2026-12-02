import { describe, expect, it } from 'vitest'
import type { Stream } from '../model'
import { formatSpan, overlapMs } from './productionTags'

const stream = (id: string, tags: Record<string, string>, label = id): Stream => ({ id, label, tags, format: '720p25', hasAudio: true, startedAt: 0, endedAt: null, lagMs: 0 })

describe('overlapMs', () => {
  const span = (startedAt: number, endedAt: number | null): Stream => ({ ...stream('x', {}), startedAt, endedAt })
  it('is the time from the latest start to the earliest end, counting a live stream up to now', () => {
    expect(overlapMs([span(0, 100_000), span(40_000, 90_000)], 200_000)).toBe(50_000)
    expect(overlapMs([span(0, null), span(60_000, null)], 200_000)).toBe(140_000)
  })
  it('is 0 for streams from different times, and for none', () => {
    expect(overlapMs([span(0, 10_000), span(20_000, 30_000)], 50_000)).toBe(0)
    expect(overlapMs([], 1)).toBe(0)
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
