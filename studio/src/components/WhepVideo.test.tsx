import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/whep', () => ({ connectWhep: vi.fn(), WHEP_CONNECT_DELAY_MS: 0 }))
import { connectWhep } from '../lib/whep'
import { WhepVideo } from './WhepVideo'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('WhepVideo sound', () => {
  it('is silent by default, as in the multiview', () => {
    const { container } = render(<WhepVideo url={null} />)
    expect(container.querySelector('video')!.muted).toBe(true)
  })
  it('follows muted and volume, also after the first render', () => {
    const { container, rerender } = render(<WhepVideo url={null} muted={false} volume={0.5} />)
    const v = container.querySelector('video')!
    expect(v.muted).toBe(false)
    expect(v.volume).toBe(0.5)
    rerender(<WhepVideo url={null} muted volume={2} />)
    expect(v.muted).toBe(true)
    expect(v.volume).toBe(1)
  })
})

const notAllowed = () => Object.assign(new Error('blocked'), { name: 'NotAllowedError' })
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })

describe('WhepVideo autoplay', () => {
  let onStream: (s: MediaStream) => void
  let mutedAtPlay: boolean[]
  let play: ReturnType<typeof vi.fn>
  const stream = {} as MediaStream
  const attach = async () => {
    await flush()
    act(() => onStream(stream))
    await flush()
  }
  beforeEach(() => {
    mutedAtPlay = []
    onStream = () => {}
    vi.mocked(connectWhep).mockImplementation(async (_u, cb) => {
      onStream = cb
      return () => {}
    })
    play = vi.fn(function (this: HTMLVideoElement) {
      mutedAtPlay.push(this.muted)
      return Promise.resolve()
    })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play as never)
  })

  it.each([false, true])('plays muted when the stream is attached (muted=%s), then applies sound', async (muted) => {
    const { container } = render(<WhepVideo url="http://x/whep" muted={muted} volume={0.5} />)
    await attach()
    const v = container.querySelector('video')!
    expect(mutedAtPlay[0]).toBe(true)
    expect(v.muted).toBe(muted)
    expect(v.volume).toBe(0.5)
  })

  it('does not play without a stream url', async () => {
    render(<WhepVideo url={null} muted={false} />)
    await flush()
    expect(play).not.toHaveBeenCalled()
  })

  it('stays muted and playing without an error when sound is refused, and retries on pointerdown', async () => {
    play.mockImplementation(function (this: HTMLVideoElement) {
      return this.muted ? Promise.resolve() : Promise.reject(notAllowed())
    })
    const { container } = render(<WhepVideo url="http://x/whep" muted={false} />)
    await attach()
    const v = container.querySelector('video')!
    expect(v.muted).toBe(true)
    expect(screen.queryByText(/Cannot connect/)).toBeNull()
    play.mockImplementation(() => Promise.resolve())
    fireEvent.pointerDown(document)
    await flush()
    expect(v.muted).toBe(false)
  })

  it('shows no connection badge when play() is refused', async () => {
    play.mockImplementation(() => Promise.reject(notAllowed()))
    render(<WhepVideo url="http://x/whep" muted={false} />)
    await attach()
    expect(screen.queryByText(/Cannot connect/)).toBeNull()
  })

  it('plays a paused element again when muted changes or the screen is shown', async () => {
    const { container, rerender } = render(<WhepVideo url="http://x/whep" muted shown={false} />)
    await attach()
    const v = container.querySelector('video')!
    expect(v.paused).toBe(true)
    const n = () => play.mock.calls.length
    const before = n()
    rerender(<WhepVideo url="http://x/whep" muted={false} shown={false} />)
    await flush()
    expect(n()).toBe(before) // hidden: nothing to play yet
    rerender(<WhepVideo url="http://x/whep" muted shown />)
    await flush()
    expect(n()).toBeGreaterThan(before)
    const mid = n()
    rerender(<WhepVideo url="http://x/whep" muted={false} shown />)
    await flush()
    expect(n()).toBeGreaterThan(mid)
  })

  it('removes the retry listeners once the sound is on and on unmount', async () => {
    play.mockImplementation(function (this: HTMLVideoElement) {
      return this.muted ? Promise.resolve() : Promise.reject(notAllowed())
    })
    const remove = vi.spyOn(document, 'removeEventListener')
    const { unmount } = render(<WhepVideo url="http://x/whep" muted={false} />)
    await attach()
    play.mockImplementation(() => Promise.resolve())
    fireEvent.pointerDown(document)
    await flush()
    const types = remove.mock.calls.map((c) => c[0])
    expect(types).toContain('pointerdown')
    expect(types).toContain('keydown')

    play.mockImplementation(function (this: HTMLVideoElement) {
      return this.muted ? Promise.resolve() : Promise.reject(notAllowed())
    })
    const second = render(<WhepVideo url="http://x/whep2" muted={false} />)
    await attach()
    remove.mockClear()
    second.unmount()
    unmount()
    expect(remove.mock.calls.map((c) => c[0])).toContain('pointerdown')
  })
})

describe('WhepVideo loader and retries', () => {
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const calls = () => vi.mocked(connectWhep).mock.calls.length
  const status = () => screen.queryByRole('status')?.textContent ?? null
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(connectWhep).mockReset()
  })
  afterEach(() => vi.useRealTimers())

  it('shows a loader until the first picture plays, and none without a url', async () => {
    vi.mocked(connectWhep).mockResolvedValue(() => {})
    const { container, rerender } = render(<WhepVideo url={null} />)
    expect(status()).toBeNull()
    rerender(<WhepVideo url="http://x/whep" />)
    await advance(0)
    expect(status()).toBe('Connecting…')
    fireEvent(container.querySelector('video')!, new Event('playing'))
    expect(status()).toBeNull()
  })

  it('tries a refused connection again every 3 s, five times in all, and then says the signal is lost', async () => {
    vi.mocked(connectWhep).mockRejectedValue(new Error('WHEP 503'))
    render(<WhepVideo url="http://x/whep" />)
    await advance(0)
    expect(calls()).toBe(1)
    expect(status()).toBe('Retrying in 3 s (try 2 of 5)')
    await advance(1000)
    expect(status()).toBe('Retrying in 2 s (try 2 of 5)')
    await advance(2000)
    expect(calls()).toBe(2)
    await advance(3000 * 3)
    expect(calls()).toBe(5)
    expect(status()).toBe('Signal lost: WHEP 503. Trying again every 30 s.')
    await advance(29_000)
    expect(calls()).toBe(5)
    await advance(1000)
    expect(calls()).toBe(6)
  })

  it('tries again when a connection that was up is lost, and lets go of the old one', async () => {
    const stops: ReturnType<typeof vi.fn>[] = []
    let lost: () => void = () => {}
    vi.mocked(connectWhep).mockImplementation(async (_u, _cb, onLost) => {
      lost = onLost ?? lost
      const stop = vi.fn()
      stops.push(stop)
      return stop
    })
    const { container } = render(<WhepVideo url="http://x/whep" />)
    await advance(0)
    fireEvent(container.querySelector('video')!, new Event('playing'))
    expect(status()).toBeNull()
    act(() => lost())
    expect(stops[0]).toHaveBeenCalled()
    expect(status()).toMatch(/^Retrying in 3 s/)
    await advance(3000)
    expect(calls()).toBe(2)
  })

  it('tries at once when the network is back, and not after it was taken down', async () => {
    vi.mocked(connectWhep).mockRejectedValue(new Error('offline'))
    const { unmount } = render(<WhepVideo url="http://x/whep" />)
    await advance(0)
    await advance(3000 * 4)
    expect(status()).toMatch(/^Signal lost/)
    const before = calls()
    act(() => { window.dispatchEvent(new Event('online')) })
    await advance(0)
    expect(calls()).toBe(before + 1)
    unmount()
    act(() => { window.dispatchEvent(new Event('online')) })
    await advance(60_000)
    expect(calls()).toBe(before + 1)
  })
})
