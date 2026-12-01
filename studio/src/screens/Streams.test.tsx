import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mk = (id: string, tags: Record<string, string>) => ({ id, label: id === 'a' || id === 'b' ? `Cup final – ${id}` : `Label ${id}`, tags, format: '720p25', hasAudio: true, startedAt: 0, endedAt: 1, lagMs: 0 })
const streams = vi.hoisted(() => [] as unknown[])
vi.mock('../state/store', () => ({ useData: () => ({ store: { status: 'ok', streams } }), isLive: () => false }))

import { takeReplayPrefill } from '../lib/productionTags'
import { Streams } from './Streams'

beforeEach(() => {
  streams.length = 0
  streams.push(mk('a', { 'openlive-production': 'p1', 'openlive-role': 'iso' }), mk('b', { 'openlive-production': 'p1', 'openlive-role': 'pgm' }), mk('c', { production: 'old' }), mk('d', {}))
  window.location.hash = '#/streams'
})
afterEach(cleanup)

const pick = (value: string) => fireEvent.change(screen.getByLabelText('Filter by production'), { target: { value } })

describe('the production filter', () => {
  it('offers both tag families and narrows the table to one production', () => {
    render(<Streams />)
    expect(screen.getByRole('option', { name: 'Cup final · openlive-production=p1 (1)' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'production=old (1)' })).toBeTruthy()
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
