import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beginOwnTake, endOwnTake, ownTakeActive, OWN_TAKE_GRACE_MS, resetOwnTake } from './ownTake'

beforeEach(() => {
  vi.useFakeTimers()
  resetOwnTake()
})
afterEach(() => vi.useRealTimers())

describe('a Take of this page', () => {
  it('is none before any Take', () => expect(ownTakeActive()).toBe(false))
  it('counts while it is in flight, and for a while after it has returned', () => {
    beginOwnTake()
    vi.advanceTimersByTime(60_000)
    expect(ownTakeActive()).toBe(true)
    endOwnTake()
    expect(ownTakeActive()).toBe(true)
    vi.advanceTimersByTime(OWN_TAKE_GRACE_MS + 1)
    expect(ownTakeActive()).toBe(false)
  })
})
