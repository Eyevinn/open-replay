import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mk = (id: string, tags: Record<string, string>, startedAt = 0, endedAt = 1) => ({ id, label: id === 'a' || id === 'b' ? `Cup final – ${id}` : `Label ${id}`, tags, format: '720p25', hasAudio: true, startedAt, endedAt, lagMs: 0 })
const streams = vi.hoisted(() => [] as unknown[])
vi.mock('../state/store', () => ({ useData: () => ({ store: { status: 'ok', streams } }), isLive: () => false }))

import { takeReplayFlowIds, takeReplayPrefill } from '../lib/productionTags'
import { Streams } from './Streams'

beforeEach(() => {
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

  it('shows Make replay from this only with a production chosen, and hands New replay the capture tags', () => {
    render(<Streams />)
    expect(screen.queryByRole('button', { name: 'Make replay from this' })).toBeNull()
    pick('openlive-production=p1')
    fireEvent.click(screen.getByRole('button', { name: 'Make replay from this' }))
    expect(window.location.hash).toBe('#/groups/new')
    expect(takeReplayPrefill()).toEqual(['openlive-production=p1', 'openlive-role=iso'])
  })
})

describe('the count and the page actions', () => {
  it('says how many streams the store holds above the list, and how many the filters leave', () => {
    render(<Streams />)
    expect(screen.getByLabelText('Streams in the store').textContent).toBe('4 streams in the store')
    pick('openlive-production=p1')
    expect(screen.getByLabelText('Streams in the store').textContent).toBe('2 of 4 streams in the store')
  })

  it('has no New replay button; a replay starts from the streams picked', () => {
    render(<Streams />)
    expect(screen.queryByRole('link', { name: 'New replay' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Start replay/ })).toBeNull()
  })
})

describe('picking streams one by one', () => {
  const tick = (label: string) => fireEvent.click(screen.getByRole('checkbox', { name: `Select ${label}` }))

  it('shows the button only with a stream ticked, and hands the ids to New replay', () => {
    render(<Streams />)
    expect(screen.queryByRole('button', { name: /Start replay/ })).toBeNull()
    tick('Label c')
    tick('Label d')
    fireEvent.click(screen.getByRole('button', { name: 'Start replay (2)' }))
    expect(window.location.hash).toBe('#/groups/new')
    expect(takeReplayFlowIds()).toEqual(['c', 'd'])
  })

  it('says how long the picked streams overlap, or that they do not', () => {
    render(<Streams />)
    tick('Label c')
    tick('Label d')
    expect(screen.getByRole('status').textContent).toBe('Footage for all of them together: 5 min')
    tick('Cup final – a')
    expect(screen.getByRole('status').textContent).toBe('These were not recorded at the same time.')
  })

  it('clears the picks', () => {
    render(<Streams />)
    tick('Label c')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByRole('button', { name: /Start replay/ })).toBeNull()
  })
})
