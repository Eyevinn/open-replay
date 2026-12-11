import { describe, expect, it } from 'vitest'
import { jumpTarget, maskParts, onlyDigits, secondOfDay } from './timeJumpLogic'

describe('the typed digits', () => {
  it('keeps digits only, at most six', () => {
    expect(onlyDigits('1a1:3-5')).toBe('1135')
    expect(onlyDigits('12345678')).toBe('123456')
  })
  it('puts the colons in and fills the rest with grey zeros', () => {
    expect(maskParts('')).toEqual({ typed: '', rest: '00:00:00' })
    expect(maskParts('1')).toEqual({ typed: '1', rest: '0:00:00' })
    expect(maskParts('11')).toEqual({ typed: '11', rest: ':00:00' })
    expect(maskParts('1135')).toEqual({ typed: '11:35', rest: ':00' })
    expect(maskParts('113520')).toEqual({ typed: '11:35:20', rest: '' })
  })
})

describe('the typed time', () => {
  it('reads hours and minutes, or with seconds; the rest is zero', () => {
    expect(secondOfDay('1135')).toBe(11 * 3600 + 35 * 60)
    expect(secondOfDay('113520')).toBe(11 * 3600 + 35 * 60 + 20)
  })
  it('refuses impossible times', () => {
    expect(secondOfDay('2400')).toBeNull()
    expect(secondOfDay('1260')).toBeNull()
    expect(secondOfDay('120061')).toBeNull()
  })
  const start = '2026-01-01T10:00:00.000Z'
  it('gives ms from the start inside the recording', () => {
    expect(jumpTarget('1135', start, 3 * 3600_000)).toBe(95 * 60_000)
  })
  it('is not recorded before the start or after the live point', () => {
    expect(jumpTarget('0959', start, 3 * 3600_000 - 1)).toBeNull() // same day, before the start
    expect(jumpTarget('1500', start, 3600_000)).toBeNull() // after live (11:00), and yesterday 15:00 is before the start
  })
  it('across midnight takes the latest moment at or before live', () => {
    const late = '2026-01-01T23:00:00.000Z'
    expect(jumpTarget('2330', late, 2 * 3600_000)).toBe(30 * 60_000) // 23:30 the first day
    expect(jumpTarget('0030', late, 2 * 3600_000)).toBe(90 * 60_000) // 00:30 the next day
    expect(jumpTarget('0130', late, 2 * 3600_000)).toBeNull() // 01:30 is after live (01:00); the day before it is before the start
  })
})
