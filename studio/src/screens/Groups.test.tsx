import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ sets: [] as unknown[], status: 'ok', deleteSet: vi.fn(), running: vi.fn(), stop: vi.fn() }))
vi.mock('../state/store', () => ({ useData: () => ({ sets: h.sets, setsState: { status: h.status, error: 'down' } }), actions: { deleteSet: h.deleteSet } }))

vi.mock('../lib/replayApi', () => ({ runningReplays: h.running, stopReplay: h.stop }))

import { Groups, selectorSummary } from './Groups'

const set = (id: string, name: string, selector: unknown) => ({ id, name, gateway: 'tams.test', selector, cameras: {}, createdAt: '' })

beforeEach(() => {
  h.sets = [set('rs-1', 'Cup final', { kind: 'endpoints', flowIds: ['f1', 'f2'] }), set('rs-2', 'Wides', { kind: 'tags', tags: ['a=b'] })]
  h.status = 'ok'
  h.deleteSet.mockReset().mockResolvedValue(undefined)
  h.running.mockReset().mockResolvedValue([])
  h.stop.mockReset().mockResolvedValue({ running: false })
  window.location.hash = '#/groups'
})
afterEach(cleanup)

describe('the replays list', () => {
  it('shows each replay with where its cameras come from, and opens it', () => {
    render(<Groups />)
    expect(screen.getByText('Cup final')).toBeTruthy()
    expect(screen.getByText('2 named streams')).toBeTruthy()
    expect(screen.getByText('Streams tagged a=b')).toBeTruthy()
    expect(selectorSummary({ kind: 'tags', tags: ['a=b', 'c=d'] })).toBe('Streams tagged a=b and c=d')
    fireEvent.click(screen.getAllByRole('button', { name: /Open replay/ })[0]!)
    expect(window.location.hash).toBe('#/replay/rs-1')
  })

  it('sends New replay to the Streams page, also when there are none', () => {
    h.sets = []
    render(<Groups />)
    expect(screen.getByText('Make your first replay')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: /New replay/ })[0]!.getAttribute('href')).toBe('#/streams')
  })

  it('asks before deleting, then deletes through the store', async () => {
    render(<Groups />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Cup final' }))
    expect(h.deleteSet).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete replay' }))
    await waitFor(() => expect(h.deleteSet).toHaveBeenCalledWith('rs-1'))
  })

  it('says so when the replays cannot be read', () => {
    h.status = 'error'
    render(<Groups />)
    expect(screen.getByText(/could not be read: down/)).toBeTruthy()
  })
})

describe('selectorSummary', () => {
  it('says what each kind of selector means', () => {
    expect(selectorSummary({ kind: 'endpoints', flowIds: ['a'] })).toBe('1 named stream')
    expect(selectorSummary({ kind: 'endpoints', flowIds: ['a', 'b'] })).toBe('2 named streams')
  })
})

describe('replays that are not kept', () => {
  it('leaves a replay made only to be run now off the list', () => {
    h.sets = [set('rs-1', 'Cup final', { kind: 'tags', tags: ['a=b'] }), { ...set('rs-2', 'Run now', { kind: 'tags', tags: ['c=d'] }), saved: false }]
    render(<Groups />)
    expect(screen.getByText('Cup final')).toBeTruthy()
    expect(screen.queryByText('Run now')).toBeNull()
  })

  it('shows the empty page when every replay is a throwaway', () => {
    h.sets = [{ ...set('rs-2', 'Run now', { kind: 'tags', tags: ['c=d'] }), saved: false }]
    render(<Groups />)
    expect(screen.getByText('Make your first replay')).toBeTruthy()
  })
})

describe('running replays', () => {
  it('marks the replays that run, and offers to stop only those', async () => {
    h.running.mockResolvedValue(['rs-2'])
    render(<Groups />)
    expect(await screen.findByText('Running')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Stop replay' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Stop all running (1)' })).toBeTruthy()
  })

  it('shows no Running pill and no stop buttons when nothing runs', async () => {
    render(<Groups />)
    await waitFor(() => expect(h.running).toHaveBeenCalled())
    expect(screen.queryByText('Running')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stop replay' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Stop all running/ })).toBeNull()
  })

  it('asks before it stops one replay, then stops it and drops its marker', async () => {
    h.running.mockResolvedValue(['rs-1', 'rs-2'])
    const { container } = render(<Groups />)
    const confirm = () => within(container.querySelector('.confirm') as HTMLElement)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Stop replay' }))[0]!)
    expect(h.stop).not.toHaveBeenCalled()
    fireEvent.click(confirm().getByRole('button', { name: 'Keep' }))
    expect(container.querySelector('.confirm')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop replay' })[0]!)
    fireEvent.click(confirm().getByRole('button', { name: 'Stop replay' }))
    await waitFor(() => expect(h.stop).toHaveBeenCalledWith('rs-1'))
    await waitFor(() => expect(screen.getAllByText('Running')).toHaveLength(1))
  })

  it('stops every running replay after one question', async () => {
    h.running.mockResolvedValue(['rs-1', 'rs-2'])
    render(<Groups />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop all running (2)' }))
    expect(h.stop).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Stop all' }))
    await waitFor(() => expect(h.stop).toHaveBeenCalledTimes(2))
    expect(h.stop.mock.calls.map((c) => c[0]).sort()).toEqual(['rs-1', 'rs-2'])
    await waitFor(() => expect(screen.queryByText('Running')).toBeNull())
  })

  it('says which replay could not be stopped, and keeps it marked', async () => {
    h.running.mockResolvedValue(['rs-1'])
    h.stop.mockRejectedValue(new Error('Strom could not be reached'))
    render(<Groups />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop all running (1)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop all' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not stop 1 replay: Strom could not be reached')
    expect(screen.getByText('Running')).toBeTruthy()
  })

  it('lists a replay that is not kept while it runs, so it can be stopped', async () => {
    h.sets = [set('rs-1', 'Cup final', { kind: 'tags', tags: ['a=b'] }), { ...set('rs-9', 'Run now', { kind: 'tags', tags: ['c=d'] }), saved: false }]
    h.running.mockResolvedValue(['rs-9'])
    render(<Groups />)
    expect(await screen.findByText('Run now')).toBeTruthy()
    expect(screen.getByText('Not saved')).toBeTruthy()
  })

  it('keeps what it showed when Strom cannot be asked', async () => {
    h.running.mockRejectedValue(new Error('down'))
    render(<Groups />)
    await waitFor(() => expect(h.running).toHaveBeenCalled())
    expect(screen.getByText('Cup final')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
