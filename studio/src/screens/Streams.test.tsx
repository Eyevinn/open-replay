import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mk = (id: string, tags: Record<string, string>, startedAt = 0, endedAt = 1) => ({ id, label: id === 'a' || id === 'b' ? `Cup final – ${id}` : `Label ${id}`, tags, format: '720p25', hasAudio: true, startedAt, endedAt, lagMs: 0 })
const streams = vi.hoisted(() => [] as unknown[])
const createSet = vi.hoisted(() => vi.fn())
const start = vi.hoisted(() => vi.fn())
const outputs = [
  { id: 'o1', name: 'Open Replay PGM', uri: 'srt://127.0.0.1:5030?mode=caller' },
  { id: 'o2', name: 'Empty', uri: '' },
]
const conns = vi.hoisted(() => ({ list: [{ id: 'default', name: 'Default' }] as { id: string; name: string }[], id: 'default', select: vi.fn() }))
vi.mock('../state/store', () => ({
  useData: () => ({ store: { status: 'ok', streams }, outputs, connections: conns.list, connectionId: conns.id }),
  isLive: () => false,
  actions: { createSet, selectConnection: conns.select },
}))
vi.mock('../lib/replaySetsApi', async (orig) => ({ ...(await orig<typeof import('../lib/replaySetsApi')>()), startReplay: start }))

import { StartRefused } from '../lib/replaySetsApi'
import { Streams } from './Streams'

beforeEach(() => {
  conns.list = [{ id: 'default', name: 'Default' }]
  conns.id = 'default'
  conns.select.mockReset()
  createSet.mockReset().mockResolvedValue('rs-1')
  start.mockReset().mockResolvedValue({})
  streams.length = 0
  streams.push(mk('a', { 'openlive-production': 'p1', 'openlive-role': 'iso' }), mk('b', { 'openlive-production': 'p1', 'openlive-role': 'pgm' }), mk('c', { production: 'old' }, 0, 600_000), mk('d', {}, 300_000, 900_000))
  window.location.hash = '#/streams'
})
afterEach(cleanup)

const pick = (value: string) => fireEvent.change(screen.getByLabelText('Filter by production'), { target: { value } })

describe('the production filter', () => {
  it('offers both tag families and narrows the table to one production', () => {
    render(<Streams />)
    expect(screen.getByRole('option', { name: 'Cup final · p1 (1)' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'old (1)' })).toBeTruthy()
    pick('openlive-production=p1')
    expect(screen.getByText('Cup final – a')).toBeTruthy()
    expect(screen.getByText('Cup final – b')).toBeTruthy()
    expect(screen.queryByText('Label c')).toBeNull()
    expect(screen.queryByText('Label d')).toBeNull()
  })

  const count = () => screen.getByLabelText('Streams shown').textContent
  const picks = () => screen.getAllByRole('checkbox', { name: /^Select / }).filter((c) => (c as HTMLInputElement).checked).length

  it('says how many streams are shown after the filters', () => {
    render(<Streams />)
    expect(count()).toContain('4 streams shown')
    pick('openlive-production=p1')
    expect(count()).toContain('2 streams shown')
  })

  it('has no Make replay from this button, now that the panel takes the streams', () => {
    render(<Streams />)
    pick('openlive-production=p1')
    expect(screen.queryByRole('button', { name: 'Make replay from this' })).toBeNull()
  })

  it('selects all the streams that are shown, and unselects them', () => {
    render(<Streams />)
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    expect(picks()).toBe(4)
    expect(screen.queryByRole('button', { name: 'Select all' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Unselect all' }))
    expect(picks()).toBe(0)
    expect(screen.queryByRole('button', { name: 'Unselect all' })).toBeNull()
  })

  it('acts only on what the filters leave, and keeps what was picked out of view', () => {
    render(<Streams />)
    pick('openlive-production=p1')
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    expect(picks()).toBe(2)
    pick('production=old')
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    expect(screen.getByRole('complementary', { name: 'Replay' }).textContent).toContain('Cameras (3)')
    fireEvent.click(screen.getByRole('button', { name: 'Unselect all' }))
    expect(screen.getByRole('complementary', { name: 'Replay' }).textContent).toContain('Cameras (2)')
  })

  it('has no New replay button; a replay starts from the panel, which waits for streams', () => {
    render(<Streams />)
    expect(screen.queryByRole('link', { name: 'New replay' })).toBeNull()
    expect((screen.getByRole('button', { name: 'Start replay' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('the replay panel', () => {
  const tick = (label: string) => fireEvent.click(screen.getByRole('checkbox', { name: `Select ${label}` }))
  const panel = () => screen.getByRole('complementary', { name: 'Replay' })
  const pasteSrt = (v = 'srt://host:5030?mode=caller') => fireEvent.change(screen.getByLabelText('Or an SRT address'), { target: { value: v } })

  it('is always there, with the name, the cameras and the output as separate sections', () => {
    render(<Streams />)
    expect(panel().textContent).toContain('Tick streams in the list to add them as cameras.')
    expect((screen.getByRole('button', { name: 'Start replay' }) as HTMLButtonElement).disabled).toBe(true)
    tick('Label c')
    tick('Label d')
    expect(screen.getByRole('heading', { name: 'Replay' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /^Cameras \(2\)/ })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /^Output/ })).toBeTruthy()
    expect(panel().textContent).toContain('Label c')
    expect(panel().textContent).toContain('Footage for all of them together: 5 min')
  })

  it('says when the picked streams were not recorded at the same time, and refuses to start them', () => {
    render(<Streams />)
    tick('Label d')
    tick('Cup final – a')
    expect(panel().textContent).toContain('These were not recorded at the same time.')
    pasteSrt()
    expect((screen.getByRole('button', { name: 'Start replay' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('removes a camera, and clears them all', () => {
    render(<Streams />)
    tick('Label c')
    tick('Label d')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Label c' }))
    expect(panel().textContent).not.toContain('Label c')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(panel().textContent).toContain('Tick streams in the list')
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('does not need an output: with none it says the replay only runs on the replay page', () => {
    render(<Streams />)
    tick('Label c')
    expect((screen.getByRole('button', { name: 'Start replay' }) as HTMLButtonElement).disabled).toBe(false)
    expect(panel().textContent).toContain('Without an output the replay only runs on the replay page.')
    expect(screen.queryByRole('option', { name: 'Empty' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Send the program to'), { target: { value: 'o1' } })
    expect(panel().textContent).not.toContain('Without an output')
  })

  it('refuses a pasted address that is not SRT, until it is fixed or cleared', () => {
    render(<Streams />)
    tick('Label c')
    const startBtn = screen.getByRole('button', { name: 'Start replay' }) as HTMLButtonElement
    pasteSrt('http://nope')
    expect(startBtn.disabled).toBe(true)
    expect(screen.getByText('An SRT address starts with srt://')).toBeTruthy()
    pasteSrt()
    expect(startBtn.disabled).toBe(false)
    pasteSrt('')
    expect(startBtn.disabled).toBe(false)
  })

  it('starts a replay without an output', async () => {
    render(<Streams />)
    tick('Label c')
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    await waitFor(() => expect(window.location.hash).toBe('#/replay/rs-1'))
    expect(start).toHaveBeenCalledWith('rs-1', undefined)
  })

  it('makes the replay with a name it makes up, starts it on the output, and opens the replay page', async () => {
    render(<Streams />)
    tick('Label c')
    tick('Label d')
    fireEvent.change(screen.getByLabelText('Send the program to'), { target: { value: 'o1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    await waitFor(() => expect(window.location.hash).toBe('#/replay/rs-1'))
    expect(createSet).toHaveBeenCalledWith(expect.stringMatching(/^Replay \d\d:\d\d$/), { kind: 'endpoints', flowIds: ['c', 'd'] }, true, 'default')
    expect(start).toHaveBeenCalledWith('rs-1', 'srt://127.0.0.1:5030?mode=caller')
  })

  it('uses the name typed, and does not list the replay when Save replay is off', async () => {
    render(<Streams />)
    tick('Label c')
    fireEvent.change(screen.getByLabelText('Name (optional)'), { target: { value: 'Cup final' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Save replay' }))
    expect(screen.queryByRole('button', { name: 'Save without starting' })).toBeNull()
    pasteSrt()
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(createSet).toHaveBeenCalledWith('Cup final', { kind: 'endpoints', flowIds: ['c'] }, false, 'default')
  })

  it('saves without starting, and opens the replay under Replays', async () => {
    render(<Streams />)
    tick('Label c')
    fireEvent.click(screen.getByRole('button', { name: 'Save without starting' }))
    await waitFor(() => expect(window.location.hash).toBe('#/groups/rs-1'))
    expect(start).not.toHaveBeenCalled()
  })

  it('shows why a start was refused, and tries again on the replay it already made', async () => {
    start.mockRejectedValueOnce(new StartRefused('refused', { ok: false, problems: [], cameras: [{ key: 'k', label: 'Label c', flowId: 'c', ok: false, reason: 'no_footage', message: 'The stream has no recording yet.' }] }))
    render(<Streams />)
    tick('Label c')
    pasteSrt()
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    expect(await screen.findByText('Label c: The stream has no recording yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    await waitFor(() => expect(window.location.hash).toBe('#/replay/rs-1'))
    expect(createSet).toHaveBeenCalledTimes(1)
  })
})

describe('the store picker', () => {
  it('is not there with one store, and lists the stores with more', () => {
    render(<Streams />)
    expect(screen.queryByLabelText('Store')).toBeNull()
    cleanup()
    conns.list = [{ id: 'default', name: 'Default' }, { id: 'tamsconn-1', name: 'Dev store' }]
    render(<Streams />)
    expect(screen.getByRole('option', { name: 'Dev store' })).toBeTruthy()
  })

  it('switches the store, and forgets the streams ticked on the other one', () => {
    conns.list = [{ id: 'default', name: 'Default' }, { id: 'tamsconn-1', name: 'Dev store' }]
    render(<Streams />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Label c' }))
    expect(screen.getByRole('complementary', { name: 'Replay' }).textContent).toContain('Cameras (1)')
    fireEvent.change(screen.getByLabelText('Store'), { target: { value: 'tamsconn-1' } })
    expect(conns.select).toHaveBeenCalledWith('tamsconn-1')
    expect(screen.getByRole('complementary', { name: 'Replay' }).textContent).toContain('Cameras (0)')
  })

  it('makes the replay on the store that is shown', async () => {
    conns.list = [{ id: 'default', name: 'Default' }, { id: 'tamsconn-1', name: 'Dev store' }]
    conns.id = 'tamsconn-1'
    render(<Streams />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Label c' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save without starting' }))
    await waitFor(() => expect(createSet).toHaveBeenCalledWith(expect.any(String), { kind: 'endpoints', flowIds: ['c'] }, true, 'tamsconn-1'))
  })
})
