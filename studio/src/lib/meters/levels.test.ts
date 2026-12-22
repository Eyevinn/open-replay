import { describe, expect, it } from 'vitest'
import { audioLevelsOf, dbToRatio, loudest, nextHold, parseMeterFrame, silentFrame, readoutOf, zoneOf } from './levels'

describe('the scale', () => {
  it('runs from -60 (empty) to 0 (full) and clamps', () => {
    expect(dbToRatio(-60)).toBe(0)
    expect(dbToRatio(0)).toBe(1)
    expect(dbToRatio(-30)).toBeCloseTo(0.5)
    expect(dbToRatio(-120)).toBe(0)
    expect(dbToRatio(6)).toBe(1)
  })
  it('is green to -18, amber to -6, red above, and silent below the scale', () => {
    expect(zoneOf(-30)).toBe('green')
    expect(zoneOf(-18)).toBe('green')
    expect(zoneOf(-12)).toBe('amber')
    expect(zoneOf(-6)).toBe('amber')
    expect(zoneOf(-3)).toBe('red')
    expect(zoneOf(-61)).toBe('silent')
    expect(zoneOf(null)).toBe('silent')
    expect(zoneOf(Number.NEGATIVE_INFINITY)).toBe('silent')
  })
  it('reads out one decimal, and minus infinity for silence', () => {
    expect(readoutOf(-12.34)).toBe('-12.3')
    expect(readoutOf(-120)).toBe('−∞')
    expect(readoutOf(null)).toBe('−∞')
  })
  it('takes the loudest channel', () => {
    expect(loudest([-20, -6])).toBe(-6)
    expect(loudest([])).toBeNull()
    expect(loudest(null)).toBeNull()
  })
});

describe('the hold line', () => {
  it('jumps to a higher peak, then falls 12 dB a second but never below the bar', () => {
    expect(nextHold(-40, -10, 100)).toBe(-10)
    expect(nextHold(-10, -40, 1000)).toBeCloseTo(-22)
    expect(nextHold(-10, -15, 1000)).toBe(-15)
    expect(nextHold(-10, -40, 0)).toBe(-10)
  })
})

describe('reading the feed', () => {
  it('keeps the levels of a frame', () => {
    expect(parseMeterFrame('{"pgm":{"peak":[-1,-2],"rms":[-3,-4]},"prv":{"peak":[-5,-6],"rms":[-7,-8]}}')).toEqual({ pgm: { peak: [-1, -2], rms: [-3, -4] }, prv: { peak: [-5, -6], rms: [-7, -8] } })
  })
  it('leaves out a screen that is not a level, and reads nonsense as empty', () => {
    expect(parseMeterFrame('{"pgm":{"peak":[-1],"rms":["x"]},"prv":{"peak":[-5],"rms":[-7]}}')).toEqual({ prv: { peak: [-5], rms: [-7] } })
    expect(parseMeterFrame('nope')).toEqual({})
    expect(parseMeterFrame('null')).toEqual({})
  })
  it('keeps each track at its place, null without a level (#271)', () => {
    const l = { peak: [-1, -2], rms: [-3, -4] }
    expect(parseMeterFrame(JSON.stringify({ tracks: { pgm: [null, l, { peak: [] }], prv: 'x' } }))).toEqual({ tracks: { pgm: [null, l, null] } })
  })
  it('empties a quiet frame without changing the number of tracks', () => {
    const l = { peak: [-1], rms: [-3] }
    expect(silentFrame({ pgm: l, tracks: { pgm: [l, l], prv: [l, null] } })).toEqual({ tracks: { pgm: [null, null], prv: [null, null] } })
    expect(silentFrame({ pgm: l })).toEqual({})
  })
  it('keeps the levels of a replay state, by block id', () => {
    expect(audioLevelsOf({ cam1: { peak: [-1, -2], rms: [-3, -4] }, bad: {} })).toEqual({ cam1: { peak: [-1, -2], rms: [-3, -4] } })
    expect(audioLevelsOf(undefined)).toEqual({})
  })
})
