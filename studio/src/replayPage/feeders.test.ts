import { describe, expect, it } from 'vitest'
import { feederOf, flowIdOfSource, programFeeder, runPlayerFor } from './feeders'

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

describe('programFeeder', () => {
  // Each of a replay's two flows has its own mixer, and so its own feeder (ADR-0013).
  it('is the cameras while a camera is on the flow\'s program', () => {
    expect(programFeeder({ program: 0 }, clipPlayers)).toBe('cameras')
  })
  it('follows a clip or a playlist on program: the clip player that plays it', () => {
    expect(programFeeder({ program: 3 }, clipPlayers)).toBe('a')
    expect(programFeeder({ program: 4 }, clipPlayers)).toBe('b')
  })
  it('is none while the mixer is not known', () => {
    expect(programFeeder({ program: null }, clipPlayers)).toBeNull()
  })
})

describe('runPlayerFor', () => {
  const both = [{ player: 'a' as const }, { player: 'b' as const }]
  it('is clip player A when a camera is on the flow\'s program or nothing is known', () => {
    expect(runPlayerFor('cameras', both)).toBe('a')
    expect(runPlayerFor(null, both)).toBe('a')
  })
  it('is the clip player that is on the flow\'s program already, so the new clip replaces what it plays', () => {
    expect(runPlayerFor('a', both)).toBe('a')
    expect(runPlayerFor('b', both)).toBe('b')
  })
  it('is none on a flow without clip players: the cameras are cued as before', () => {
    expect(runPlayerFor('cameras', [])).toBeNull()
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
