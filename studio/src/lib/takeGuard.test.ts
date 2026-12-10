import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardedTake, TAKE_LIMIT_MS } from './takeGuard'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('guardedTake: the Take button always comes back', () => {
  it('is busy while the Take runs and free when it is done', async () => {
    const busy: boolean[] = []
    const ok = await guardedTake(async () => 1, { setBusy: (b) => busy.push(b), onError: () => {} })
    expect(ok).toBe(true)
    expect(busy).toEqual([true, false])
  })
  it('frees the button and shows the error after a failure', async () => {
    const busy: boolean[] = []
    const errors: string[] = []
    const ok = await guardedTake(() => Promise.reject(new Error('Strom did not answer')), { setBusy: (b) => busy.push(b), onError: (m) => errors.push(m) })
    expect(ok).toBe(false)
    expect(busy).toEqual([true, false])
    expect(errors).toEqual(['Could not Take: Strom did not answer'])
  })
  it('frees the button after 12 s when the request never answers, and says so', async () => {
    expect(TAKE_LIMIT_MS).toBe(12_000)
    const busy: boolean[] = []
    const errors: string[] = []
    const run = guardedTake(() => new Promise(() => undefined), { setBusy: (b) => busy.push(b), onError: (m) => errors.push(m) })
    await vi.advanceTimersByTimeAsync(11_999)
    expect(busy).toEqual([true])
    await vi.advanceTimersByTimeAsync(2)
    expect(await run).toBe(false)
    expect(busy).toEqual([true, false])
    expect(errors[0]).toMatch(/did not finish within 12 s/)
  })
})
