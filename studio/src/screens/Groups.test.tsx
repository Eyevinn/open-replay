import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ sets: [] as unknown[], status: 'ok', deleteSet: vi.fn() }))
vi.mock('../state/store', () => ({ useData: () => ({ sets: h.sets, setsState: { status: h.status, error: 'down' } }), actions: { deleteSet: h.deleteSet } }))

import { Groups, selectorSummary } from './Groups'

const set = (id: string, name: string, selector: unknown) => ({ id, name, gateway: 'tams.test', selector, cameras: {}, createdAt: '' })

beforeEach(() => {
  h.sets = [set('rs-1', 'Cup final', { kind: 'endpoints', flowIds: ['f1', 'f2'] }), set('rs-2', 'Wides', { kind: 'tags', tags: ['a=b'] })]
  h.status = 'ok'
  h.deleteSet.mockReset().mockResolvedValue(undefined)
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

  it('offers New replay, also when there are none', () => {
    h.sets = []
    render(<Groups />)
    expect(screen.getByText('Make your first replay')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: /New replay/ })[0]!.getAttribute('href')).toBe('#/groups/new')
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
