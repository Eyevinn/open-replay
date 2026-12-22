import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Stream } from '../model'

/** The fake backend: two-track, four-track and silent cameras, and the names saved on them. */
const h = vi.hoisted(() => ({
  streams: [] as unknown[],
  listeners: new Set<() => void>(),
  nameChannel: vi.fn(),
}))
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useData: () => {
      const streams = useSyncExternalStore((l) => (h.listeners.add(l), () => h.listeners.delete(l)), () => h.streams)
      return { store: { status: 'ok', streams, error: '' } }
    },
    actions: { nameChannel: h.nameChannel },
  }
})

import { SAVE_AFTER_MS, SoundTab } from './SoundTab'

const camera = (n: number, tracks: number, names: string[] = []): Stream => ({
  id: `cam-${n}`, label: `Camera ${n}`, tags: {}, format: '1080p50', hasAudio: tracks > 0, startedAt: 0, endedAt: null, lagMs: 0,
  channels: Array.from({ length: tracks }, (_, index) => ({ index, label: '', ...(names[index] ? { name: names[index] } : {}) })),
})

beforeEach(() => {
  vi.useFakeTimers()
  h.streams = [camera(1, 2), camera(2, 4), camera(3, 0)]
  h.nameChannel.mockReset().mockImplementation(async (id: string, index: number, name: string) => {
    h.streams = (h.streams as Stream[]).map((s) => (s.id !== id ? s : { ...s, channels: s.channels!.map((c) => (c.index === index ? { ...c, name: name || undefined } : c)) }))
    h.listeners.forEach((l) => l())
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const fields = () => screen.queryAllByRole('textbox') as HTMLInputElement[]
const pick = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const picked = () => screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)
const wait = (ms = SAVE_AFTER_MS) => act(() => vi.advanceTimersByTimeAsync(ms))
const type = (at: number, value: string) => {
  act(() => fields()[at]!.focus())
  fireEvent.change(fields()[at]!, { target: { value } })
}
const enter = () => act(async () => void fireEvent.keyDown(document.activeElement!, { key: 'Enter' }))

describe('the Sound tab', () => {
  it('has a button per camera, the first picked, and a row per track', () => {
    render(<SoundTab />)
    expect(screen.getByRole('heading', { name: 'Audio tracks' })).toBeTruthy()
    expect(picked()).toEqual(['Camera 1'])
    expect(fields().map((f) => f.placeholder)).toEqual(['Track 1', 'Track 2'])
    expect(screen.getByText('A2')).toBeTruthy()
    pick('Camera 2')
    expect(picked()).toEqual(['Camera 2'])
    expect(fields()).toHaveLength(4)
    expect(screen.getByText('A4')).toBeTruthy()
  })

  it('says that a camera without audio has no sound', () => {
    render(<SoundTab />)
    pick('Camera 3')
    expect(screen.getByText('Camera 3 has no sound')).toBeTruthy()
    expect(fields()).toHaveLength(0)
  })

  it('shows the saved names', () => {
    h.streams = [camera(1, 2, ['Arena'])]
    render(<SoundTab />)
    expect(fields().map((f) => f.value)).toEqual(['Arena', ''])
  })

  it('saves what is typed after a short pause, and shows Saved for a moment', async () => {
    render(<SoundTab />)
    type(0, 'Are')
    type(0, 'Arena ')
    expect(h.nameChannel).not.toHaveBeenCalled()
    await wait()
    expect(h.nameChannel.mock.calls).toEqual([['cam-1', 0, 'Arena']])
    expect(screen.getByRole('status').textContent).toBe('Saved')
    // The space being typed stays while the field has the focus.
    expect(fields()[0]!.value).toBe('Arena ')
    await wait(1500)
    expect(screen.queryByRole('status')).toBeNull()
    act(() => fields()[0]!.blur())
    expect(fields()[0]!.value).toBe('Arena')
  })

  it('saves at once when the field or the tab is left', () => {
    const { unmount } = render(<SoundTab />)
    type(0, 'Arena')
    act(() => fields()[1]!.focus())
    expect(h.nameChannel).toHaveBeenLastCalledWith('cam-1', 0, 'Arena')
    type(1, 'Commentator')
    unmount()
    expect(h.nameChannel).toHaveBeenLastCalledWith('cam-1', 1, 'Commentator')
  })

  it('saves only spaces as no name, and takes 24 characters at most', async () => {
    h.streams = [camera(1, 2, ['Arena'])]
    render(<SoundTab />)
    expect(fields()[0]!.maxLength).toBe(24)
    type(0, '   ')
    await wait()
    expect(h.nameChannel).toHaveBeenLastCalledWith('cam-1', 0, '')
    act(() => fields()[0]!.blur())
    expect(fields()[0]!.value).toBe('')
  })

  it('says when a name was not saved, and keeps what was typed', async () => {
    h.nameChannel.mockRejectedValue(new Error('no database'))
    render(<SoundTab />)
    type(0, 'Arena')
    await wait()
    act(() => fields()[0]!.blur())
    expect(screen.getByRole('alert').textContent).toContain('no database')
    expect(screen.queryByRole('status')).toBeNull()
    expect(fields()[0]!.value).toBe('Arena')
  })

  it('goes with Enter to the next track, then to the next camera with an unnamed track, then leaves the field', async () => {
    h.streams = [camera(1, 2), camera(2, 0), camera(3, 2, ['Arena', 'Booth']), camera(4, 2, ['Arena'])]
    render(<SoundTab />)
    type(0, 'Arena')
    await enter()
    expect(document.activeElement).toBe(fields()[1])
    type(1, 'Commentator')
    await enter()
    // Camera 2 has no sound and camera 3 is all named.
    expect(picked()).toEqual(['Camera 4'])
    expect(document.activeElement).toBe(fields()[1])
    type(1, 'Interview')
    await enter()
    // Every track of every camera has a name now.
    expect(document.activeElement).toBe(document.body)
    expect(picked()).toEqual(['Camera 4'])
  })

  it('goes back round to an earlier camera, and only leaves when every track has a name', async () => {
    h.streams = [camera(1, 1), camera(2, 1)]
    render(<SoundTab />)
    pick('Camera 2')
    type(0, 'Booth')
    await enter()
    expect(picked()).toEqual(['Camera 1'])
    expect(document.activeElement).toBe(fields()[0])
    type(0, 'Arena')
    await enter()
    expect(document.activeElement).toBe(document.body)
    expect(h.nameChannel.mock.calls).toEqual([['cam-2', 0, 'Booth'], ['cam-1', 0, 'Arena']])
  })
})
