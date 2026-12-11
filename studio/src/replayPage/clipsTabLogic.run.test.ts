import { describe, expect, it } from 'vitest'
import { barTimes, clipOnPlayer, clipRun, pickRun } from './clipsTabLogic'
import { makeView } from './testView'
import type { Clip } from '../model'

const S = 1_000_000_000n
const ns = (s: number) => (1_000n * S + BigInt(s) * S).toString()
const inst = (s: number) => ({ t: ns(s), utc: null })
const clip = (id: string, a: number, b: number): Clip => ({ id, groupId: 'g', number: 1, name: id, streamId: 'c', inT: ns(a), outT: ns(b), at: 0, durationMs: 0, tags: [] })
const view = (speed: number | null, at: number, a = 10, b = 20, live = false) => makeView({ motion: { speed, live, cursor: { at: inst(at), frame: null }, cue: { in: inst(a), out: inst(b), endAction: 'freeze' } } })

describe('clipOnPlayer', () => {
  const clips = [clip('x', 10, 20), clip('y', 10, 15), clip('z', 30, 40)]
  it('finds the clip by the cue In, and prefers the held id among clips with the same In', () => {
    expect(clipOnPlayer(view(1, 12), clips, null)?.id).toBe('x')
    expect(clipOnPlayer(view(1, 12), clips, 'y')?.id).toBe('y')
    expect(clipOnPlayer(view(1, 32, 30, 40), clips, 'y')?.id).toBe('z')
  })
  it('is null without a cue or a matching clip', () => {
    expect(clipOnPlayer(makeView(), clips, 'x')).toBeNull()
    expect(clipOnPlayer(view(1, 12, 11, 20), clips, null)).toBeNull()
  })
})

describe('clipRun', () => {
  const c = clip('x', 10, 20)
  it('Total counts the speed, Played is the cursor from In over the speed', () => {
    expect(clipRun(view(0.5, 14), c, 1)).toEqual({ clipId: 'x', screen: 'pgm', playing: true, totalMs: 20000, playedMs: 8000 })
  })
  it('paused uses the last speed above 0 and is not playing', () => {
    const r = clipRun(view(0, 14), c, 0.5)
    expect(r.playing).toBe(false)
    expect(r.totalMs).toBe(20000)
    expect(r.playedMs).toBe(8000)
  })
  it('clamps Played to [0, Total] (before In, in the tail) and is never NaN', () => {
    expect(clipRun(view(1, 8), c, 1).playedMs).toBe(0)
    expect(clipRun(view(1, 25), c, 1)).toMatchObject({ playedMs: 10000, playing: false })
    const odd = clipRun(view(null, 14), c, Number.NaN)
    expect(Number.isNaN(odd.totalMs) || Number.isNaN(odd.playedMs)).toBe(false)
  })
  it('live is not playing', () => {
    expect(clipRun(view(1, 14, 10, 20, true), c, 1).playing).toBe(false)
  })
})

describe('pickRun and barTimes', () => {
  const r = (id: string, playing: boolean) => ({ clipId: id, screen: 'pgm' as const, playing, totalMs: 1000, playedMs: 0 })
  it('picks a playing run over a held one, else the first held', () => {
    expect(pickRun([r('a', false), r('b', true)])?.clipId).toBe('b')
    expect(pickRun([null, r('b', false)])?.clipId).toBe('b')
    expect(pickRun([null, null])).toBeNull()
  })
  it('falls back to the selected clip, then to zeros', () => {
    expect(barTimes(null, clip('x', 10, 14))).toEqual({ total: 4000, played: 0, left: 4000 })
    expect(barTimes(null, { ...clip('x', 10, 12), speed: 0.5 })).toEqual({ total: 4000, played: 0, left: 4000 }) // 2 s at 50 %
    expect(barTimes(null, null)).toEqual({ total: 0, played: 0, left: 0 })
    expect(barTimes({ clipId: 'x', screen: 'pgm', playing: true, totalMs: 5000, playedMs: 2000 }, null)).toEqual({ total: 5000, played: 2000, left: 3000 })
  })
})
