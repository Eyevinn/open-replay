import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { existsSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const at = (h: number, m: number, day = 2) => new Date(2026, 11, day, h, m).getTime()
const mk = (id: string, label: string, tags: Record<string, string>, over: Record<string, unknown> = {}) => ({ id, label, tags, format: '1080p50', hasAudio: true, startedAt: at(9, 5), endedAt: null, lagMs: 0, ...over })
const streams = vi.hoisted(() => [] as unknown[])
const sets = vi.hoisted(() => [] as unknown[])
const conns = vi.hoisted(() => ({ list: [{ id: 'default', name: 'Default' }] as { id: string; name: string }[], id: 'default', select: vi.fn() }))
vi.mock('../state/store', () => ({
  useData: () => ({ store: { status: 'ok', streams }, sets, connections: conns.list, connectionId: conns.id }),
  actions: { selectConnection: conns.select },
}))
vi.mock('../lib/useNow', () => ({ useNow: () => new Date(2026, 11, 2, 12, 0).getTime() }))

import { Streams } from './Streams'

beforeEach(() => {
  conns.list = [{ id: 'default', name: 'Default' }]
  conns.id = 'default'
  streams.length = 0
  sets.length = 0
  streams.push(
    mk('flow-aaa', 'Cup final – Cam 1', { 'openlive-production': 'p1', 'openlive-role': 'iso', 'openlive-input': '1' }),
    mk('flow-bbb', 'Cup final – Cam 2', { 'openlive-production': 'p1', 'openlive-role': 'iso', 'openlive-input': '2' }, { lagMs: 1000 }),
    mk('flow-ccc', 'Cup final – Program', { 'openlive-production': 'p1', 'openlive-role': 'pgm', 'openlive-input': '3' }),
    mk('flow-ddd', 'Old thing', {}, { startedAt: at(14, 0, 1), endedAt: at(16, 12, 1) }),
  )
})
afterEach(cleanup)

describe('the Streams page', () => {
  it('shows the head with the recording count and store name, and no store picker with one store', () => {
    render(<Streams />)
    expect(screen.getByText('3 recording · Default')).toBeTruthy()
    expect(screen.queryByLabelText('Store')).toBeNull()
  })

  it('has a store picker only with more than one store', () => {
    conns.list = [{ id: 'default', name: 'Default' }, { id: 'x', name: 'Dev store' }]
    render(<Streams />)
    fireEvent.change(screen.getByLabelText('Store'), { target: { value: 'x' } })
    expect(conns.select).toHaveBeenCalledWith('x')
  })

  it('lists program flows too, with the lamp, the lag and the start time', () => {
    render(<Streams />)
    expect(screen.getByText('Program')).toBeTruthy()
    expect(screen.getAllByTitle('Recording')).toHaveLength(2)
    expect(screen.getAllByTitle('Falling behind')).toHaveLength(1)
    expect(screen.getAllByTitle('Stopped')).toHaveLength(1)
    expect(screen.getByText('1.0 s')).toBeTruthy()
    expect(screen.getAllByText('09:05').length).toBeGreaterThan(0)
    expect(screen.getByText('Stopped', { selector: 'td' })).toBeTruthy()
  })

  it('turns the lamp amber at 1000 ms and not below', () => {
    streams.length = 0
    streams.push(mk('f1', 'Alpha', {}, { lagMs: 999 }), mk('f2', 'Bravo', {}, { lagMs: 1000 }))
    render(<Streams />)
    const lamps = screen.getAllByRole('img')
    expect(lamps.map((l) => l.className)).toEqual(['lamp on', 'lamp warn'])
  })

  it('finds by display name, production name or flow id, case-insensitively', () => {
    render(<Streams />)
    const box = screen.getByPlaceholderText('Find a stream, production or flow id')
    fireEvent.change(box, { target: { value: 'FLOW-DDD' } })
    expect(screen.getByText('Old thing')).toBeTruthy()
    expect(screen.queryByText('Cam 1')).toBeNull()
    fireEvent.change(box, { target: { value: 'cup final' } })
    expect(screen.getByText('Cam 1')).toBeTruthy()
    expect(screen.queryByText('Old thing')).toBeNull()
    fireEvent.change(box, { target: { value: 'nothing here' } })
    expect(screen.getByText('No stream matches.')).toBeTruthy()
  })

  it('opens a row to its detail and closes it again', () => {
    render(<Streams />)
    expect(screen.queryByText('Flow id')).toBeNull()
    fireEvent.click(screen.getByText('Cam 1'))
    expect(screen.getByText('Flow id')).toBeTruthy()
    expect(screen.getByText('flow-aaa')).toBeTruthy()
    expect(screen.getByText('1080p50 · 50 fps')).toBeTruthy()
    expect(screen.getByText('openlive-role=iso')).toBeTruthy()
    expect(screen.getByText('09:05 until now')).toBeTruthy()
    expect(screen.getByText('No replay')).toBeTruthy()
    fireEvent.click(screen.getByText('Cam 1'))
    expect(screen.queryByText('Flow id')).toBeNull()
  })

  it('shows the span of a stopped stream', () => {
    render(<Streams />)
    fireEvent.click(screen.getByText('Old thing'))
    expect(screen.getByText('1 Dec 14:00 to 1 Dec 16:12')).toBeTruthy()
  })

  it('lists under Used by the replays that name the stream', () => {
    sets.push(
      { id: 's1', name: 'Goals', selector: { kind: 'endpoints', flowIds: ['flow-aaa'] }, cameras: {} },
      { id: 's2', name: 'Other replay', selector: { kind: 'endpoints', flowIds: ['flow-ddd'] }, cameras: {} },
      { id: 's3', name: 'Whole cup', selector: { kind: 'tags', tags: ['openlive-production=p1'] }, cameras: {} },
    )
    render(<Streams />)
    fireEvent.click(screen.getByText('Cam 1'))
    expect(screen.getByText('Goals, Whole cup')).toBeTruthy()
  })

  it('has no checkboxes and no replay panel any more', () => {
    render(<Streams />)
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(existsSync(new URL('../components/ReplayPanel.tsx', import.meta.url))).toBe(false)
  })
})
