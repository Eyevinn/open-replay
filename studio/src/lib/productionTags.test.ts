import { describe, expect, it } from 'vitest'
import type { Stream } from '../model'
import { formatSpan, overlapMs, productionOptions, replayTagsFor, setReplayFlowIds, setReplayPrefill, takeReplayFlowIds, takeReplayPrefill } from './productionTags'

const stream = (id: string, tags: Record<string, string>, label = id): Stream => ({ id, label, tags, format: '720p25', hasAudio: true, startedAt: 0, endedAt: null, lagMs: 0 })

describe('productionOptions', () => {
  it('lists each production tag once, from both tag families, without counting the program', () => {
    const opts = productionOptions([
      stream('a', { 'openlive-production': 'p1', 'openlive-role': 'iso' }, 'Cup final – Cam 1'),
      stream('b', { 'openlive-production': 'p1', 'openlive-role': 'iso' }, 'Cup final – Cam 2'),
      stream('c', { 'openlive-production': 'p1', 'openlive-role': 'pgm' }, 'Cup final – PGM'),
      stream('d', { production: 'old' }, 'Old – x'),
      stream('e', { replay_group: 'x' }),
    ])
    expect(opts).toEqual([{ tag: 'openlive-production=p1', cameras: 2, name: 'Cup final' }, { tag: 'production=old', cameras: 1, name: null }])
  })
})

describe('replayTagsFor', () => {
  it('adds the iso role for an Open Live capture, so the program is left out, and nothing for an older production', () => {
    expect(replayTagsFor('openlive-production=p1')).toEqual(['openlive-production=p1', 'openlive-role=iso'])
    expect(replayTagsFor('production=old')).toEqual(['production=old'])
  })
})

describe('the prefill', () => {
  it('is read once', () => {
    setReplayPrefill(['a=b'])
    expect(takeReplayPrefill()).toEqual(['a=b'])
    expect(takeReplayPrefill()).toBeNull()
  })
})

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

describe('the stream id hand-over', () => {
  it('is read once', () => {
    setReplayFlowIds(['a', 'b'])
    expect(takeReplayFlowIds()).toEqual(['a', 'b'])
    expect(takeReplayFlowIds()).toBeNull()
  })
})
