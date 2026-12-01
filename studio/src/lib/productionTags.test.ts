import { describe, expect, it } from 'vitest'
import type { Stream } from '../model'
import { productionOptions, replayTagsFor, setReplayPrefill, takeReplayPrefill } from './productionTags'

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
