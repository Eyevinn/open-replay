import { afterEach, describe, expect, it } from 'vitest'
import { checkLengths, loadLength, startLength } from './quickLogic'

afterEach(() => localStorage.clear())

describe('checkLengths', () => {
  it('accepts 1 to 6 whole seconds from 1 to 120 and returns them ascending', () => {
    expect(checkLengths(['30', '5', '120', '1'])).toEqual({ ok: true, lengths: [1, 5, 30, 120] })
    expect(checkLengths(['7'])).toEqual({ ok: true, lengths: [7] })
    expect(checkLengths([' 8 ', '2', '3', '4', '5', '6']).ok).toBe(true)
  })
  it('refuses none and more than six', () => {
    expect(checkLengths([]).ok).toBe(false)
    expect(checkLengths(['1', '2', '3', '4', '5', '6', '7']).ok).toBe(false)
  })
  it('refuses a length out of range, empty, fractional or not a number', () => {
    for (const bad of ['0', '121', '-5', '', ' ', '1.5', 'abc', '1e1', '5 s']) expect(checkLengths(['10', bad]).ok, bad).toBe(false)
  })
  it('refuses a duplicate', () => {
    expect(checkLengths(['10', '10']).ok).toBe(false)
    expect(checkLengths(['10', '010']).ok).toBe(false)
  })
})

describe('startLength', () => {
  it('uses the last picked when it is a button', () => expect(startLength(30, [5, 10, 30])).toBe(30))
  it('uses 10 when nothing is picked or the pick is gone, if 10 is a button', () => {
    expect(startLength(null, [5, 10, 30])).toBe(10)
    expect(startLength(15, [5, 10, 30])).toBe(10)
  })
  it('uses the second button when 10 is not one, and the only one when there is one', () => {
    expect(startLength(null, [5, 20, 40])).toBe(20)
    expect(startLength(7, [3, 8, 9])).toBe(8)
    expect(startLength(null, [45])).toBe(45)
  })
})

describe('loadLength', () => {
  it('reads the saved length against the given list', () => {
    localStorage.setItem('open-replay.replay.quickLengthS', '45')
    expect(loadLength([20, 45])).toBe(45)
    expect(loadLength()).toBe(10)
    expect(loadLength([20, 40])).toBe(40)
  })
})
