import { describe, expect, it } from 'vitest'
import { feederOf, flowIdOfSource, prvPlayerFor, runPlayerFor, screenFeeders } from './feeders'

// Three cameras, so clip player A is mixer input 3 and clip player B is input 4.
const clipPlayers = [{ player: 'a' as const, index: 3 }, { player: 'b' as const, index: 4 }]

describe('feederOf', () => {
  it('says whether a mixer input is a camera or one of the clip players', () => {
    expect([0, 1, 2].map((i) => feederOf(i, clipPlayers))).toEqual(['cameras', 'cameras', 'cameras'])
    expect(feederOf(3, clipPlayers)).toBe('a')
    expect(feederOf(4, clipPlayers)).toBe('b')
    expect(feederOf(null, clipPlayers)).toBeNull()
  })

  it('takes every input for a camera on a replay without clip players', () => {
    expect(feederOf(2, [])).toBe('cameras')
  })
})

describe('screenFeeders', () => {
  it('gives PRV a player of its own when it is fed by another group than PGM', () => {
    expect(screenFeeders({ program: 0, preview: 4 }, clipPlayers)).toEqual({ pgm: 'cameras', prv: 'b', prvOwn: true })
  })

  it('swaps after a Take: PGM is clip player B, PRV is the cameras', () => {
    expect(screenFeeders({ program: 4, preview: 0 }, clipPlayers)).toEqual({ pgm: 'b', prv: 'cameras', prvOwn: true })
  })

  it('follows a playlist on program: PGM is clip player A', () => {
    expect(screenFeeders({ program: 3, preview: 4 }, clipPlayers)).toEqual({ pgm: 'a', prv: 'b', prvOwn: true })
  })

  it('has no player of its own for PRV when both show cameras: one timeline, so PRV mirrors PGM', () => {
    expect(screenFeeders({ program: 0, preview: 1 }, clipPlayers)).toEqual({ pgm: 'cameras', prv: 'cameras', prvOwn: false })
  })

  it('has none while the mixer is not known', () => {
    expect(screenFeeders({ program: null, preview: null }, clipPlayers)).toEqual({ pgm: null, prv: null, prvOwn: false })
  })
})

const both = [{ player: 'a' as const }, { player: 'b' as const }]
const onlyA = [{ player: 'a' as const }]

describe('prvPlayerFor', () => {
  it('is clip player B while B is not on program', () => {
    expect(prvPlayerFor({ pgm: 'cameras' }, both)).toBe('b')
    expect(prvPlayerFor({ pgm: 'a' }, both)).toBe('b')
  })
  it('is clip player A once B is on program (after a Take), so PRV keeps a player of its own', () => {
    expect(prvPlayerFor({ pgm: 'b' }, both)).toBe('a')
  })
  it('is none on a replay without clip player B, and none while B is on air with no A', () => {
    expect(prvPlayerFor({ pgm: 'cameras' }, onlyA)).toBeNull()
    expect(prvPlayerFor({ pgm: 'b' }, [{ player: 'b' }])).toBeNull()
  })
})

describe('runPlayerFor', () => {
  it('runs a playlist on clip player A for PGM, and on PRV\'s own player for PRV', () => {
    expect(runPlayerFor('pgm', { pgm: 'cameras' }, both)).toBe('a')
    expect(runPlayerFor('prv', { pgm: 'cameras' }, both)).toBe('b')
    expect(runPlayerFor('prv', { pgm: 'a' }, both)).toBe('b')
  })

  it('runs it for PRV on clip player A while B is on program, and for PGM on B itself, so PRV\'s player is not borrowed', () => {
    expect(runPlayerFor('prv', { pgm: 'b' }, both)).toBe('a')
    expect(runPlayerFor('pgm', { pgm: 'b' }, both)).toBe('b')
    expect(runPlayerFor('pgm', { pgm: 'a' }, both)).toBe('a')
    expect(runPlayerFor('pgm', { pgm: 'cameras' }, both)).toBe('a')
  })

  it('uses A whatever is selected on a replay without clip player B', () => {
    expect(runPlayerFor('prv', { pgm: 'cameras' }, onlyA)).toBe('a')
  })
})

describe('flowIdOfSource', () => {
  it('reads the TAMS flow id out of a player\'s source', () => {
    expect(flowIdOfSource('tams+https://gw.example/flows/60015b09-04df-5b29-aa24-7db19d542037')).toBe('60015b09-04df-5b29-aa24-7db19d542037')
    expect(flowIdOfSource('tams+https://gw.example/flows/f1?x=1')).toBe('f1')
  })
  it('is null without a source or without a flow in it', () => {
    expect(flowIdOfSource(null)).toBeNull()
    expect(flowIdOfSource('')).toBeNull()
    expect(flowIdOfSource('srt://host:1')).toBeNull()
  })
})
