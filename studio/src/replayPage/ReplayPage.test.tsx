import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import { ReplayPage } from './ReplayPage'
import { actions } from '../state/store'
import { makeView } from './testView'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

function fakeClient(connected: boolean) {
  const v = makeView({ connected })
  return { subscribe: () => () => {}, getView: () => v } as unknown as ReplayV3Client
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})
afterEach(() => {
  cleanup()
  actions.setTally(false)
  vi.unstubAllGlobals()
})

describe('the replay page header', () => {
  it('shows the group name and Connected while the replay connection is up', () => {
    render(<ReplayPage title="Semi-final" client={fakeClient(true)} />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Semi-final')
    const pill = screen.getByText('Connected')
    expect(pill.className).toContain('ok')
    expect(screen.queryByText('Offline')).toBeNull()
  })

  it('shows Offline, not green, when the connection is down', () => {
    render(<ReplayPage title="Semi-final" client={fakeClient(false)} />)
    const pill = screen.getByText('Offline')
    expect(pill.className).not.toContain('ok')
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('shows NOT ON AIR in both pills, which cannot be clicked, and no red frame', () => {
    const { container } = render(<ReplayPage title="G" client={fakeClient(true)} />)
    const pills = screen.getAllByText('NOT ON AIR').map((t) => t.closest('.rp-pill')!)
    expect(pills.map((p) => p.id)).toEqual(['tally', 'tally2'])
    const before = container.innerHTML
    for (const p of pills) {
      expect(p.querySelector('button, a')).toBeNull()
      expect(p.getAttribute('title')).toBeNull()
      p.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    expect(container.innerHTML).toBe(before)
    expect(container.querySelector('#vid')!.className).not.toContain('air')
  })

  it('turns both pills red with ON AIR and puts the frame on the video when the on-air flag is on', () => {
    const { container } = render(<ReplayPage title="G" client={fakeClient(true)} />)
    act(() => actions.setTally(true))
    expect(screen.queryByText('NOT ON AIR')).toBeNull()
    const pills = screen.getAllByText('ON AIR').map((t) => t.closest('.rp-pill')!)
    expect(pills).toHaveLength(2)
    for (const p of pills) expect(p.className).toContain('on')
    expect(container.querySelector('#vid')!.className).toContain('air')
    act(() => actions.setTally(false))
    expect(screen.getAllByText('NOT ON AIR')).toHaveLength(2)
  })

  it('has a gear that goes to Settings', () => {
    render(<ReplayPage title="G" client={fakeClient(true)} />)
    const gear = screen.getByTitle('Settings') as HTMLAnchorElement
    expect(gear.getAttribute('href')).toBe('#/settings')
  })

  it('has the picture box the fit sizes, and the Output title', () => {
    const { container } = render(<ReplayPage title="G" client={fakeClient(true)} />)
    expect(container.querySelector('#viewer #vid')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Output')
  })
})
