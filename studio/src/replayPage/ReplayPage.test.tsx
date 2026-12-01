import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import { ReplayPage } from './ReplayPage'
import { actions } from '../state/store'
import { makeView } from './testView'
import { cancelLayer } from './overlays/overlayStore'

const { startReplay, stopReplay } = vi.hoisted(() => ({ startReplay: vi.fn(), stopReplay: vi.fn() }))
vi.mock('../lib/replayApi', async (orig) => ({ ...(await orig<typeof import('../lib/replayApi')>()), stopReplay }))
vi.mock('../lib/replaySetsApi', async (orig) => ({ ...(await orig<typeof import('../lib/replaySetsApi')>()), startReplay }))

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

describe('Stop replay and Restart replay in the header (#38)', () => {
  const srt = 'srt://127.0.0.1:5031?mode=caller'
  const setup = (connected: boolean, over: { srtUri?: string | null } = {}) => {
    const onStatus = vi.fn()
    render(<ReplayPage title="Semi-final" client={fakeClient(connected)} session={{ groupId: 'g1', srtUri: srt, outputName: 'Slot 1', onStatus, ...over }} />)
    return onStatus
  }
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
  const dialog = () => screen.getByRole('dialog')
  beforeEach(() => {
    startReplay.mockReset()
    stopReplay.mockReset()
  })
  afterEach(() => {
    act(() => cancelLayer())
  })

  it('shows both buttons, connected or offline', () => {
    for (const connected of [true, false]) {
      setup(connected)
      expect(button('Restart replay')).toBeTruthy()
      expect(button('Stop replay')).toBeTruthy()
      cleanup()
    }
  })

  it('has neither button without a session', () => {
    render(<ReplayPage title="G" client={fakeClient(true)} />)
    expect(screen.queryByRole('button', { name: 'Stop replay' })).toBeNull()
  })

  it('Stop names the output, and Cancel makes no call', () => {
    setup(true)
    fireEvent.click(button('Stop replay'))
    expect(dialog().textContent).toContain('Stop the replay?')
    expect(dialog().textContent).toContain('The program output to Slot 1 stops.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(stopReplay).not.toHaveBeenCalled()
  })

  it('Stop confirms with stopReplay once and hands the stopped status on', async () => {
    stopReplay.mockResolvedValue({ running: false })
    const onStatus = setup(false)
    fireEvent.click(button('Stop replay'))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Stop replay' }))
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith({ running: false }))
    expect(stopReplay).toHaveBeenCalledTimes(1)
    expect(stopReplay).toHaveBeenCalledWith('g1')
  })

  it('Restart warns of about 10 seconds and calls startReplay once with the replay id and the srtUri', async () => {
    const next = { running: true, flowId: 'f2' }
    startReplay.mockResolvedValue(next)
    const onStatus = setup(true)
    fireEvent.click(button('Restart replay'))
    expect(dialog().textContent).toContain('The program output stops for about 10 seconds.')
    expect(startReplay).not.toHaveBeenCalled()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Restart replay' }))
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith(next))
    expect(startReplay).toHaveBeenCalledTimes(1)
    expect(startReplay).toHaveBeenCalledWith('g1', srt)
  })

  it('Restart works for a replay without an output: it starts again without an address', async () => {
    startReplay.mockResolvedValue({ running: true, flowId: 'f2' })
    setup(true, { srtUri: null })
    expect(button('Restart replay').disabled).toBe(false)
    fireEvent.click(button('Restart replay'))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Restart replay' }))
    await waitFor(() => expect(startReplay).toHaveBeenCalledWith('g1', undefined))
  })

  it('disables and relabels both buttons while a call runs, then shows the error in a toast and re-enables them', async () => {
    let fail!: (e: Error) => void
    stopReplay.mockReturnValue(new Promise((_, rej) => (fail = rej)))
    setup(true)
    fireEvent.click(button('Stop replay'))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Stop replay' }))
    await waitFor(() => expect(button('Stopping…').disabled).toBe(true))
    expect(button('Restart replay').disabled).toBe(true)
    await act(async () => fail(new Error('Strom said no')))
    expect(await screen.findByText('Strom said no')).toBeTruthy()
    expect(button('Stop replay').disabled).toBe(false)
    expect(button('Restart replay').disabled).toBe(false)
  })

  it('shows Restarting… while a restart runs', async () => {
    startReplay.mockReturnValue(new Promise(() => {}))
    setup(true)
    fireEvent.click(button('Restart replay'))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Restart replay' }))
    await waitFor(() => expect(button('Restarting…').disabled).toBe(true))
    expect(button('Stop replay').disabled).toBe(true)
  })
})

describe('Take in the header', () => {
  it('is there, enabled, when a different camera is in preview, and not there without a mixer', () => {
    const { unmount } = render(<ReplayPage title="Semi-final" client={fakeClient(true)} take={{ groupId: 'g1', program: 0, preview: 1, onMixer: vi.fn() }} />)
    const take = within(document.querySelector('.rp-head') as HTMLElement).getByRole('button', { name: 'Take' }) as HTMLButtonElement
    expect(take.disabled).toBe(false)
    unmount()
    render(<ReplayPage title="Semi-final" client={fakeClient(true)} />)
    expect(screen.queryByRole('button', { name: 'Take' })).toBeNull()
  })
})

