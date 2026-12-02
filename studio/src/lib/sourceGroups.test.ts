import { describe, expect, it } from 'vitest'
import type { Stream } from '../model'
import { displayName, frameRate, groupStreams, isProgram } from './sourceGroups'

const stream = (id: string, label: string, tags: Record<string, string> = {}, format = '1080p50'): Stream => ({ id, label, tags, format, hasAudio: true, startedAt: 0, endedAt: null, lagMs: 0 })
const names = (g: ReturnType<typeof groupStreams>[number]) => g.streams.map((s) => displayName(s, g))
const one = (streams: Stream[]) => {
  const g = groupStreams(streams)[0]
  if (!g) throw new Error('no group')
  return g
}

describe('groupStreams', () => {
  it('groups Open Live capture flows by production, shows short names, ordered by openlive-input', () => {
    const groups = groupStreams([
      stream('b', 'Match day – Camera 2', { 'openlive-production': 'p1', 'openlive-role': 'iso', 'openlive-input': '2' }),
      stream('a', 'Match day – Camera 1', { 'openlive-production': 'p1', 'openlive-role': 'iso', 'openlive-input': '1' }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe('openlive-production=p1')
    expect(groups[0]!.name).toBe('Match day')
    expect(names(groups[0]!)).toEqual(['Camera 1', 'Camera 2'])
  })

  it('orders by input numerically, inputs before streams without one', () => {
    const g = one([
      stream('x', 'P – Alpha', { 'openlive-production': 'p' }),
      stream('c', 'P – Zed', { 'openlive-production': 'p', 'openlive-input': '10' }),
      stream('d', 'P – Yak', { 'openlive-production': 'p', 'openlive-input': '9' }),
    ])
    expect(names(g)).toEqual(['Yak', 'Zed', 'Alpha'])
  })

  it('groups a production tag by its value, and source_name is the display name', () => {
    const g = one([stream('a', 'whatever', { production: 'Studio show', source_name: 'Host' })])
    expect(g.name).toBe('Studio show')
    expect(g.key).toBe('production=Studio show')
    expect(displayName(g.streams[0]!, g)).toBe('Host')
  })

  it('groups untagged labels sharing a prefix', () => {
    const all = groupStreams([stream('a', 'Studio B - Camera 2'), stream('b', 'Studio B - Camera 3')])
    const g = all[0]!
    const rest = all.slice(1)
    expect(rest).toHaveLength(0)
    expect(g.name).toBe('Studio B')
    expect(g.key).toBe('label=Studio B')
    expect(names(g)).toEqual(['Camera 2', 'Camera 3'])
  })

  it('reads the other separators', () => {
    const g = one([stream('a', 'Hall: One'), stream('b', 'Hall / Two')])
    expect(g.name).toBe('Hall')
    expect(names(g)).toEqual(['One', 'Two'])
  })

  it('puts a lone prefix in Other with the full label', () => {
    const g = one([stream('a', 'Rig - Camera 1')])
    expect(g.key).toBe('other')
    expect(g.name).toBe('Other')
    expect(displayName(g.streams[0]!, g)).toBe('Rig - Camera 1')
    expect(displayName(g.streams[0]!)).toBe('Rig - Camera 1')
  })

  it('does not let a tagged stream count towards a label prefix', () => {
    const groups = groupStreams([stream('a', 'Rig - Camera 1'), stream('b', 'Rig - Camera 2', { production: 'Other show' })])
    expect(groups.map((g) => g.key)).toEqual(['production=Other show', 'other'])
  })

  it('adds the start of the id to two groups with the same name', () => {
    const groups = groupStreams([
      stream('a', 'Match day – Camera 1', { 'openlive-production': '3f9a1c2e-0000' }),
      stream('b', 'Match day – Camera 1', { 'openlive-production': '7b11d0aa-1111' }),
    ])
    expect(groups.map((g) => g.name)).toEqual(['Match day · 3f9a1c2e', 'Match day · 7b11d0aa'])
  })

  it('takes the most common label name, else the tag value', () => {
    expect(groupStreams([stream('a', 'A – 1', { 'openlive-production': 'p' }), stream('b', 'B – 1', { 'openlive-production': 'p' }), stream('c', 'B – 2', { 'openlive-production': 'p' })])[0]!.name).toBe('B')
    expect(groupStreams([stream('a', 'Camera', { 'openlive-production': 'p9' })])[0]!.name).toBe('p9')
  })

  it('orders groups A to Z ignoring case with Other last, and streams naturally', () => {
    const groups = groupStreams([
      stream('o', 'Loose'),
      stream('z', 'zeta – x', { 'openlive-production': 'z' }),
      stream('a', 'Alpha – x', { 'openlive-production': 'a' }),
      stream('m', 'beta', { production: 'beta' }),
      stream('c10', 'Hall - Camera 10'),
      stream('c2', 'Hall - Camera 2'),
    ])
    expect(groups.map((g) => g.name)).toEqual(['Alpha', 'beta', 'Hall', 'zeta', 'Other'])
    expect(names(groups[2]!)).toEqual(['Camera 2', 'Camera 10'])
  })

  it('keeps a program flow in its production, and isProgram says so', () => {
    const g = one([
      stream('a', 'Match day – Camera 1', { 'openlive-production': 'p1', 'openlive-role': 'iso' }),
      stream('p', 'Match day – PGM', { 'openlive-production': 'p1', 'openlive-role': 'pgm' }),
    ])
    expect(g.streams).toHaveLength(2)
    expect(g.streams.map(isProgram)).toEqual([false, true])
  })
})

describe('displayName', () => {
  it('falls back to the label, then to the start of the id', () => {
    expect(displayName(stream('abcdef123456', 'Camera 2'))).toBe('Camera 2')
    expect(displayName(stream('abcdef123456', ''))).toBe('abcdef12')
  })
})

describe('frameRate', () => {
  it('reads the rate from the format, empty when there is none', () => {
    expect(frameRate(stream('a', 'a', {}, '1080p50'))).toBe('50 fps')
    expect(frameRate(stream('a', 'a', {}, '1080p60'))).toBe('60 fps')
    expect(frameRate(stream('a', 'a', {}, 'mp2t'))).toBe('')
    expect(frameRate(stream('a', 'a', {}, '1080p'))).toBe('')
  })
})
