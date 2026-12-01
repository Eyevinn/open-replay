import { describe, expect, it } from 'vitest'
import { defaultFrames, frameNsOf, framesFromSeconds, framesNs, framesSeconds, maxFrames, outAfter, outputState, secondsShown } from './outputLogic'
import { makeView } from './testView'
import type { Clip } from '../model'

const F25 = frameNsOf(40_000_000)
const F2997 = frameNsOf(33_366_667)
const F50 = frameNsOf(20_000_000)

describe('Seconds after in frames', () => {
  it('is one second by default at every frame rate', () => {
    expect(defaultFrames(F25)).toBe(25)
    expect(defaultFrames(F50)).toBe(50)
    expect(defaultFrames(F2997)).toBe(30)
    expect(secondsShown(defaultFrames(F25), F25)).toBe('1')
    expect(secondsShown(defaultFrames(F2997), F2997)).toBe('1')
  })
  it('counts a frame as one second until the grid is known', () => {
    expect(frameNsOf(null)).toBe(1_000_000_000n)
    expect(defaultFrames(frameNsOf(null))).toBe(1)
  })
  it('rounds what is typed to whole frames and keeps it between 0 and 10 s', () => {
    expect(framesFromSeconds(0.4, F25)).toBe(10)
    expect(framesFromSeconds(0.5, F2997)).toBe(15)
    expect(framesFromSeconds(0.43, F25)).toBe(11)
    expect(framesFromSeconds(-3, F25)).toBe(0)
    expect(framesFromSeconds(99, F25)).toBe(250)
    expect(framesFromSeconds(99, F2997)).toBe(maxFrames(F2997))
    expect(framesFromSeconds(NaN, F25)).toBeNull()
  })
  it('shows at most one decimal', () => {
    expect(secondsShown(11, F25)).toBe('0.4')
    expect(secondsShown(0, F25)).toBe('0')
    expect(secondsShown(250, F25)).toBe('10')
  })
  it('converts with BigInt: ns, backend seconds and Out plus after', () => {
    expect(framesNs(25, F25)).toBe(1_000_000_000n)
    expect(framesSeconds(10, F25)).toBeCloseTo(0.4, 9)
    expect(outAfter('1000000000000000000', 25, F25)).toBe('1000000001000000000')
  })
})

const inst = (t: string) => ({ t, utc: null })
const clip = { id: 'c1', name: 'Kickflip', inT: '1000000000', outT: '5000000000' } as Clip
const cueOf = (inT = '1000000000') => ({ in: inst(inT), out: inst('6000000000'), endAction: 'freeze' as const })
const NO_RUN = { now: null, next: null }

describe('Cued and Playing clip, from state', () => {
  it('shows a dash for both with nothing open', () => {
    expect(outputState(makeView(), null, NO_RUN)).toEqual({ cued: { text: '–', amber: false }, playing: '–' })
  })
  it('is cued (amber) when Strom holds the cue at In, paused, with the playhead on In', () => {
    const v = makeView({ motion: { cue: cueOf(), speed: 0, live: false, cursor: { at: inst('1000000000'), frame: null } } })
    expect(outputState(v, clip, NO_RUN)).toEqual({ cued: { text: 'Kickflip', amber: true }, playing: '–' })
  })
  it('drops the cue when play starts', () => {
    const v = makeView({ motion: { cue: cueOf(), speed: 1, live: false, cursor: { at: inst('1000000000'), frame: null } } })
    expect(outputState(v, clip, NO_RUN)).toEqual({ cued: { text: '–', amber: false }, playing: 'Kickflip' })
  })
  it('drops the cue when the playhead is more than 0.05 s off In, and keeps it within', () => {
    const at = (t: string) => makeView({ motion: { cue: cueOf(), speed: 0, live: false, cursor: { at: inst(t), frame: null } } })
    expect(outputState(at('1049000000'), clip, NO_RUN).cued.amber).toBe(true)
    expect(outputState(at('1051000000'), clip, NO_RUN)).toEqual({ cued: { text: '–', amber: false }, playing: 'Kickflip' })
  })
  it('is not cued when the cue is another clip, or there is no cue', () => {
    const other = makeView({ motion: { cue: cueOf('9000000000'), speed: 0, live: false } })
    expect(outputState(other, clip, NO_RUN).cued.amber).toBe(false)
    expect(outputState(makeView({ motion: { speed: 0, live: false } }), clip, NO_RUN).playing).toBe('Kickflip')
  })
  it('shows a dash for Playing clip when live', () => {
    expect(outputState(makeView({ motion: { live: true, speed: 1 } }), clip, NO_RUN).playing).toBe('–')
  })
  it('shows the next entry of a run in normal colour, and the entry playing', () => {
    expect(outputState(makeView(), null, { now: 'A', next: 'B' })).toEqual({ cued: { text: 'B', amber: false }, playing: 'A' })
  })
})
