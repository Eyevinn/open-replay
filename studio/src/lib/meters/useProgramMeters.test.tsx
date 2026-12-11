import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useProgramMeters } from './useProgramMeters'

class FakeEventSource {
  static all: FakeEventSource[] = []
  onmessage: ((e: MessageEvent<string>) => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  constructor(readonly url: string) {
    FakeEventSource.all.push(this)
  }
  close() {
    this.closed = true
  }
  say(data: string) {
    this.onmessage?.({ data } as MessageEvent<string>)
  }
}

beforeEach(() => {
  FakeEventSource.all = []
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', FakeEventSource)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const frame = (peak: number) => JSON.stringify({ pgm: { peak: [peak, peak], rms: [peak - 6, peak - 6] } })

describe('useProgramMeters', () => {
  it('opens the replay\'s meter feed on the API and returns its latest frame', () => {
    const { result } = renderHook(() => useProgramMeters('g 1', 'f1|f2'))
    expect(FakeEventSource.all).toHaveLength(1)
    expect(FakeEventSource.all[0]!.url).toContain('/api/v1/groups/g%201/meters')
    expect(result.current).toEqual({})
    act(() => FakeEventSource.all[0]!.say(frame(-10)))
    expect(result.current.pgm!.peak).toEqual([-10, -10])
    act(() => FakeEventSource.all[0]!.say(frame(-20)))
    expect(result.current.pgm!.peak).toEqual([-20, -20])
  })
  it('falls back to empty when the feed goes quiet', () => {
    const { result } = renderHook(() => useProgramMeters('g', 'f'))
    act(() => FakeEventSource.all[0]!.say(frame(-10)))
    act(() => void vi.advanceTimersByTime(3100))
    expect(result.current).toEqual({})
  })
  it('reconnects after an error, and again for a restarted replay (new flows)', () => {
    const { result, rerender } = renderHook(({ k }) => useProgramMeters('g', k), { initialProps: { k: 'a' } })
    act(() => FakeEventSource.all[0]!.say(frame(-10)))
    act(() => FakeEventSource.all[0]!.onerror?.())
    expect(FakeEventSource.all[0]!.closed).toBe(true)
    expect(result.current).toEqual({})
    act(() => void vi.advanceTimersByTime(5100))
    expect(FakeEventSource.all).toHaveLength(2)
    rerender({ k: 'b' })
    expect(FakeEventSource.all[1]!.closed).toBe(true)
    expect(FakeEventSource.all).toHaveLength(3)
  })
  it('closes the feed when the page goes, and opens none when disabled or without EventSource', () => {
    const { unmount } = renderHook(() => useProgramMeters('g', 'f'))
    unmount()
    expect(FakeEventSource.all[0]!.closed).toBe(true)
    renderHook(() => useProgramMeters('g', 'f', false))
    expect(FakeEventSource.all).toHaveLength(1)
    vi.stubGlobal('EventSource', undefined)
    const { result } = renderHook(() => useProgramMeters('g', 'f'))
    expect(result.current).toEqual({})
  })
})
