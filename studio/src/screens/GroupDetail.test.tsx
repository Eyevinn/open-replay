import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stopReplay = vi.fn()
const replayStatus = vi.fn()
const check = vi.fn()
vi.mock('../lib/replayApi', () => ({ replayStatus: (...a: unknown[]) => replayStatus(...a), stopReplay: (...a: unknown[]) => stopReplay(...a) }))
vi.mock('../lib/replaySetsApi', () => ({ replaySetsApi: { check: (...a: unknown[]) => check(...a) } }))
vi.mock('../state/store', () => ({
  useData: () => ({
    sets: [{ id: 'g1', name: 'Semi-final', gateway: 'tams.test', selector: { kind: 'tags', tags: ['a=b'] }, cameras: { video_in_0: { offsetMs: 40 } }, createdAt: '' }],
    setsState: { status: 'ok', error: '' },
    outputs: [{ id: 'o1', name: 'Open Live slot 1', uri: 'srt://127.0.0.1:5031?mode=caller' }],
  }),
  actions: { editCamera: vi.fn(), renameSet: vi.fn() },
}))

import { GroupDetail } from './GroupDetail'

const running = { running: true, srtUri: 'srt://127.0.0.1:5031?mode=caller' }

beforeEach(() => {
  stopReplay.mockReset()
  replayStatus.mockReset()
  check.mockReset()
  check.mockResolvedValue({ ok: true, problems: [], cameras: [{ key: 'video_in_0', label: 'Cam A', flowId: 'f-a', ok: true, width: 1280, height: 720 }] })
})
afterEach(cleanup)

describe('the replay screen: cameras and Stop replay', () => {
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

  it('asks first, naming the replay and the output, and stops only when confirmed', async () => {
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

  it('shows the error when Stop fails or times out, and offers Stop again', async () => {
    replayStatus.mockResolvedValue(running)
    stopReplay.mockRejectedValue(new Error('The API did not answer within 40 s.'))
    render(<GroupDetail id="g1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop replay' }))
    fireEvent.click(screen.getByRole('alertdialog').querySelector('button.danger')!)
    expect(await screen.findByText('The API did not answer within 40 s.')).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect((screen.getByRole('button', { name: 'Stop replay' }) as HTMLButtonElement).disabled).toBe(false)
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

describe('the cameras of a replay', () => {
  it('shows what the store holds for each camera, with the operator\'s offset', async () => {
    replayStatus.mockResolvedValue({ running: false })
    render(<GroupDetail id="g1" />)
    expect(await screen.findByDisplayValue('40')).toBeTruthy()
    expect(screen.getByText('1280×720')).toBeTruthy()
    expect(screen.getByText('OK')).toBeTruthy()
    expect(check).toHaveBeenCalledWith('g1')
  })

  it('names a camera that failed the check, and says the replay will not start', async () => {
    replayStatus.mockResolvedValue({ running: false })
    check.mockResolvedValue({ ok: false, problems: [], cameras: [{ key: 'video_in_0', label: 'Cam A', flowId: 'f-a', ok: false, reason: 'no_footage', message: 'The stream has no recording yet.' }] })
    render(<GroupDetail id="g1" />)
    expect(await screen.findByText('The stream has no recording yet.')).toBeTruthy()
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByText('The replay will not start until every camera passes.')).toBeTruthy()
  })

  it('says so when the store cannot be checked', async () => {
    replayStatus.mockResolvedValue({ running: false })
    check.mockRejectedValue(new Error('the store answered 502'))
    render(<GroupDetail id="g1" />)
    expect(await screen.findByText(/could not be checked: the store answered 502/)).toBeTruthy()
  })
})
