import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stopReplay = vi.fn()
const replayStatus = vi.fn()
vi.mock('../lib/replayApi', () => ({ replayStatus: (...a: unknown[]) => replayStatus(...a), stopReplay: (...a: unknown[]) => stopReplay(...a) }))
vi.mock('../state/store', () => ({
  useData: () => ({
    groups: [{ id: 'g1', name: 'Semi-final', members: [], rule: null, createdAt: 0, lastOpenedAt: null }],
    outputs: [{ id: 'o1', name: 'Open Live slot 1', uri: 'srt://127.0.0.1:5031?mode=caller' }],
  }),
  getStreams: () => [],
  matchingStreams: () => [],
  streamById: () => undefined,
  actions: {},
}))

import { GroupDetail } from './GroupDetail'

const running = { running: true, srtUri: 'srt://127.0.0.1:5031?mode=caller' }

beforeEach(() => {
  stopReplay.mockReset()
  replayStatus.mockReset()
})
afterEach(cleanup)

describe('Stop replay on the group detail screen', () => {
  it('is not offered while the replay is stopped', async () => {
    replayStatus.mockResolvedValue({ running: false })
    render(<GroupDetail id="g1" />)
    await waitFor(() => expect(replayStatus).toHaveBeenCalledWith('g1'))
    expect(screen.queryByRole('button', { name: 'Stop replay' })).toBeNull()
  })

  it('still offers Stop replay, with a note that the state is unknown, when the status call fails', async () => {
    replayStatus.mockRejectedValue(new Error('502'))
    render(<GroupDetail id="g1" />)
    expect(await screen.findByRole('button', { name: 'Stop replay' })).toBeTruthy()
    expect(screen.getByText(/state of the replay is unknown/)).toBeTruthy()
  })

  it('asks first, naming the group and the output, and stops only when confirmed', async () => {
    replayStatus.mockResolvedValue(running)
    stopReplay.mockResolvedValue({ running: false })
    render(<GroupDetail id="g1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop replay' }))
    expect(screen.getByText('Stop the replay for Semi-final? The program output to Open Live slot 1 stops.')).toBeTruthy()
    expect(stopReplay).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog')
    fireEvent.click(dialog.querySelector('button.danger')!)
    await waitFor(() => expect(stopReplay).toHaveBeenCalledWith('g1'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('does not stop when cancelled', async () => {
    replayStatus.mockResolvedValue(running)
    render(<GroupDetail id="g1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop replay' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(stopReplay).not.toHaveBeenCalled()
  })
})
