import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TAB_HIDDEN_CLOSE_MS, useTabHidden } from './tabHidden'
import { setVisibility } from './testVisibility'

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  setVisibility('visible')
  vi.useRealTimers()
})

describe('useTabHidden', () => {
  it('is true only after the tab has been hidden for the whole time, and false as soon as it is visible', async () => {
    const { result } = renderHook(() => useTabHidden())
    act(() => setVisibility('hidden'))
    await advance(TAB_HIDDEN_CLOSE_MS - 1)
    expect(result.current).toBe(false)
    await advance(1)
    expect(result.current).toBe(true)
    act(() => setVisibility('visible'))
    expect(result.current).toBe(false)
  })

  it('starts counting again after a short hide', async () => {
    const { result } = renderHook(() => useTabHidden())
    act(() => setVisibility('hidden'))
    await advance(40_000)
    act(() => setVisibility('visible'))
    act(() => setVisibility('hidden'))
    await advance(40_000)
    expect(result.current).toBe(false)
    await advance(20_000)
    expect(result.current).toBe(true)
  })

  it('counts from the mount when the tab is already hidden', async () => {
    setVisibility('hidden')
    const { result } = renderHook(() => useTabHidden())
    await advance(TAB_HIDDEN_CLOSE_MS)
    expect(result.current).toBe(true)
  })

  it('goes by the time since it went hidden, not by the timer alone', async () => {
    const { result } = renderHook(() => useTabHidden())
    act(() => setVisibility('hidden'))
    vi.setSystemTime(Date.now() + TAB_HIDDEN_CLOSE_MS) // the time has passed, the timer has not run
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(result.current).toBe(true)
  })

  it('takes no notice of blur and focus', async () => {
    const { result } = renderHook(() => useTabHidden())
    act(() => { window.dispatchEvent(new Event('blur')) })
    await advance(TAB_HIDDEN_CLOSE_MS * 2)
    expect(result.current).toBe(false)
  })
})
