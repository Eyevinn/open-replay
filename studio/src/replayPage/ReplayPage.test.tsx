import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import { ReplayPage } from './ReplayPage'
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

  it('shows NOT ON AIR and clicking it changes nothing', () => {
    const { container } = render(<ReplayPage title="G" client={fakeClient(true)} />)
    const pill = screen.getByText('NOT ON AIR').closest('.rp-pill')!
    const before = container.innerHTML
    pill.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(screen.getByText('NOT ON AIR')).toBeTruthy()
    expect(pill.className).not.toContain('on')
    expect(container.innerHTML).toBe(before)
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
