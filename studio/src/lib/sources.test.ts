import { describe, expect, it } from 'vitest'
import type { Stream } from '../model'
import { sourcesOf } from './sources'

const stream = (id: string, label: string, tags: Record<string, string> = {}, over: Partial<Stream> = {}): Stream => ({ id, label, tags, format: '1080p50', hasAudio: true, startedAt: 0, endedAt: null, lagMs: 0, ...over })
const set = (selector: Parameters<typeof sourcesOf>[0]['selector'], cameras = {}) => ({ selector, cameras })

describe('sourcesOf, named streams', () => {
  const streams = [stream('f1', 'Cam 1', { angle: 'video_in_0' }), stream('f2', 'Cam 2', {}, { endedAt: 5 })]

  it('keeps the replay order, marks a stream the store lacks, and a stopped one', () => {
    const out = sourcesOf(set({ kind: 'endpoints', flowIds: ['f2', 'gone-flow-id', 'f1'] }), streams)
    expect(out.map((s) => [s.flowId, s.state, s.rate])).toEqual([
      ['f2', 'no-signal', ''],
      ['gone-flow-id', 'missing', ''],
      ['f1', 'live', '50 fps'],
    ])
    expect(out[1]!.name).toBe('gone-flo')
  })

  it('names a camera by the replay own label under its key, else by displayName', () => {
    const out = sourcesOf(set({ kind: 'endpoints', flowIds: ['f1', 'f2'] }, { video_in_0: { label: 'Wide' }, f2: { label: 'Tight' } }), streams)
    expect(out.map((s) => [s.key, s.name])).toEqual([['video_in_0', 'Wide'], ['f2', 'Tight']])
    expect(sourcesOf(set({ kind: 'endpoints', flowIds: ['f1'] }), streams)[0]!.name).toBe('Cam 1')
  })

  it('takes the key from openlive-source when there is no angle tag', () => {
    expect(sourcesOf(set({ kind: 'endpoints', flowIds: ['f9'] }), [stream('f9', 'X', { 'openlive-source': 'src-a' })])[0]!.key).toBe('src-a')
  })
})

describe('sourcesOf, tags', () => {
  const streams = [
    stream('a', 'Match – Cam 2', { 'openlive-production': 'p1', 'openlive-input': '2', game: 'g1' }),
    stream('b', 'Match – Cam 1', { 'openlive-production': 'p1', 'openlive-input': '1', game: 'g1' }),
    stream('pgm', 'Match – Program', { 'openlive-production': 'p1', 'openlive-role': 'pgm', game: 'g1' }),
    stream('c', 'Other – Cam', { 'openlive-production': 'p2', game: 'g2' }),
  ]

  it('lists every stream with all the tags, the program flow left out, in the order of the groups', () => {
    const out = sourcesOf(set({ kind: 'tags', tags: ['game=g1'] }), streams)
    expect(out.map((s) => [s.flowId, s.name])).toEqual([['b', 'Cam 1'], ['a', 'Cam 2']])
  })

  it('needs all the tags, and finds none when no stream has them', () => {
    expect(sourcesOf(set({ kind: 'tags', tags: ['game=g1', 'openlive-production=p2'] }), streams)).toEqual([])
    expect(sourcesOf(set({ kind: 'tags', tags: ['game=zzz'] }), streams)).toEqual([])
  })
})

describe('the frame rate odd one out', () => {
  const sel = { kind: 'tags' as const, tags: ['g=1'] }
  const t = { g: '1' }

  it('flags a live source that differs from the most common rate', () => {
    const out = sourcesOf(set(sel), [stream('a', 'A', t), stream('b', 'B', t), stream('c', 'C', t, { format: '1080p60' })])
    expect(out.map((s) => s.odd)).toEqual([false, false, true])
  })

  it('does not count a stopped or missing source, or flag a stream without a rate', () => {
    const out = sourcesOf(set(sel), [stream('a', 'A', t), stream('b', 'B', t, { format: '1080p60', endedAt: 9 }), stream('c', 'C', t, { format: 'mp2t' })])
    expect(out.map((s) => s.odd)).toEqual([false, false, false])
  })
})
