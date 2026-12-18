import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_URL } from '../lib/api'
import { Thumb, THUMB_RETRY_MS } from './Thumb'

const clip = { id: 'clip:1', inT: '1800000000000000000' }

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Thumb (ADR-0024)', () => {
  it('asks the API for the camera\'s image at the clip\'s In and shows it once loaded', () => {
    const { container } = render(<Thumb clip={clip} streamId="cam-2" />)
    const img = container.querySelector('img')!
    expect(img.getAttribute('src')).toBe(`${API_URL}/api/v1/clips/clip%3A1/thumbnail?streamId=cam-2&v=${clip.inT}`)
    expect(container.querySelector('.thumb')!.classList.contains('has')).toBe(false)
    fireEvent.load(img)
    expect(container.querySelector('.thumb')!.classList.contains('has')).toBe(true)
  })

  it('keeps the placeholder on a 404 and asks again later, a few times, with a new address each time', () => {
    const { container } = render(<Thumb clip={clip} streamId="cam-1" />)
    const src = () => container.querySelector('img')!.getAttribute('src')!
    const seen = [src()]
    for (const ms of THUMB_RETRY_MS) {
      fireEvent.error(container.querySelector('img')!)
      act(() => void vi.advanceTimersByTime(ms - 1))
      expect(src()).toBe(seen.at(-1)) // not yet
      act(() => void vi.advanceTimersByTime(1))
      seen.push(src())
    }
    expect(new Set(seen).size).toBe(seen.length)
    expect(container.querySelector('.thumb')!.classList.contains('has')).toBe(false)
    // After the last retry it stops.
    fireEvent.error(container.querySelector('img')!)
    act(() => void vi.advanceTimersByTime(120_000))
    expect(src()).toBe(seen.at(-1))
  })

  it('a retry that loads shows the image and stops asking', () => {
    const { container } = render(<Thumb clip={clip} streamId="cam-1" />)
    fireEvent.error(container.querySelector('img')!)
    act(() => void vi.advanceTimersByTime(THUMB_RETRY_MS[0]!))
    fireEvent.load(container.querySelector('img')!)
    expect(container.querySelector('.thumb')!.classList.contains('has')).toBe(true)
    const src = container.querySelector('img')!.getAttribute('src')
    act(() => void vi.advanceTimersByTime(120_000))
    expect(container.querySelector('img')!.getAttribute('src')).toBe(src)
  })

  it('a moved In is another picture: the address changes, the last image is not shown for it', () => {
    const { container, rerender } = render(<Thumb clip={clip} streamId="cam-1" />)
    fireEvent.load(container.querySelector('img')!)
    rerender(<Thumb clip={{ ...clip, inT: '1800000005000000000' }} streamId="cam-1" />)
    expect(container.querySelector('img')!.getAttribute('src')).toContain('v=1800000005000000000')
    expect(container.querySelector('.thumb')!.classList.contains('has')).toBe(false)
  })

  it('a marker of no footage for this In and camera asks for nothing', () => {
    const { container } = render(<Thumb clip={{ ...clip, thumbs: { 'cam-1': { inT: clip.inT, state: 'nofootage' } } }} streamId="cam-1" />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.thumb')).not.toBeNull()
  })
})
