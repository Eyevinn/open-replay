import { describe, expect, it } from 'vitest'
import { feederOf, prvUsesB, runPlayerFor, screenFeeders } from './feeders'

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

describe('runPlayerFor', () => {
  it('runs a playlist on clip player A for PGM, and on clip player B for PRV', () => {
    expect(runPlayerFor('pgm', { pgm: 'cameras' }, true)).toBe('a')
    expect(runPlayerFor('prv', { pgm: 'cameras' }, true)).toBe('b')
    expect(runPlayerFor('prv', { pgm: 'a' }, true)).toBe('b')
  })

  it('has no player for PRV while clip player B is on program', () => {
    expect(runPlayerFor('prv', { pgm: 'b' }, true)).toBeNull()
    expect(runPlayerFor('pgm', { pgm: 'b' }, true)).toBe('a')
  })

  it('uses A whatever is selected on a replay without clip player B', () => {
    expect(runPlayerFor('prv', { pgm: 'cameras' }, false)).toBe('a')
  })
})

describe('prvUsesB', () => {
  it('puts a PRV camera on clip player B while B is not on program', () => {
    expect(prvUsesB({ pgm: 'cameras' }, true)).toBe(true)
    expect(prvUsesB({ pgm: 'a' }, true)).toBe(true)
  })
  it('does not once B is on program (after a Take): cueing it would change the program', () => {
    expect(prvUsesB({ pgm: 'b' }, true)).toBe(false)
  })
  it('does not on a replay without clip player B', () => {
    expect(prvUsesB({ pgm: 'cameras' }, false)).toBe(false)
  })
})
