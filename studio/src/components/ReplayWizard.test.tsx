import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  streams: [] as unknown[],
  outputs: [] as unknown[],
  createSet: vi.fn(),
  updateSet: vi.fn(),
  start: vi.fn(),
}))
vi.mock('../state/store', () => ({
  useData: () => ({ store: { status: 'ok', streams: h.streams }, outputs: h.outputs, connectionId: 'c2' }),
  actions: { createSet: h.createSet, updateSet: h.updateSet },
}))
vi.mock('../lib/replaySetsApi', async (orig) => ({ ...(await orig<typeof import('../lib/replaySetsApi')>()), startReplay: h.start }))

vi.mock('../lib/graphicsApi', () => ({ graphicsApi: { list: vi.fn(async () => [{ id: 'gfx-1', name: 'Score bug', address: 'https://g.example.com' }]) } }))

import { StartRefused } from '../lib/replaySetsApi'
import { ReplayWizard } from './ReplayWizard'
import type { ReplaySet } from '../model'

const stream = (id: string, label: string, over: Record<string, unknown> = {}) => ({ id, label, tags: {}, format: '1080p50', hasAudio: false, startedAt: 0, endedAt: null, lagMs: 0, ...over })
const ol = (id: string, label: string, over: Record<string, unknown> = {}) => stream(id, label, { tags: { 'openlive-production': 'p1', 'openlive-role': 'iso' }, ...over })

beforeEach(() => {
  h.streams = [
    ol('a', 'Match day – Camera 1'),
    ol('b', 'Match day – Camera 2', { endedAt: 5 }),
    stream('pgm', 'Match day – PGM', { tags: { 'openlive-production': 'p1', 'openlive-role': 'pgm' } }),
    stream('c', 'Lone', { tags: { production: 'Studio show' }, format: '1080p60' }),
  ]
  h.outputs = [{ id: 'o1', name: 'Replay 1', uri: 'srt://h:1' }, { id: 'o2', name: 'Bad', uri: 'rtmp://x' }]
  h.createSet.mockReset().mockResolvedValue('rs-new')
  h.updateSet.mockReset().mockResolvedValue(undefined)
  h.start.mockReset().mockResolvedValue({})
  window.location.hash = '#/groups'
})
afterEach(cleanup)

const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }))
const nextBtn = () => screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement
const tick = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(name) }))
const editSet = (over: Partial<ReplaySet> = {}): ReplaySet => ({ id: 'rs-1', name: 'Cup', gateway: 'g', selector: { kind: 'endpoints', flowIds: ['a'] }, cameras: {}, createdAt: '', ...over })

describe('the pop-up', () => {
  it('opens a new replay on step 1, focus on the name, Cancel, Esc and the backdrop close it', () => {
    const onClose = vi.fn()
    const { container } = render(<ReplayWizard onClose={onClose} />)
    expect(screen.getByRole('dialog', { name: 'New replay' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Saturday match'))
    expect(screen.getByText('Name (optional)')).toBeTruthy()
    expect(screen.getByText('Without a name, the replay runs once and is not saved.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.mouseDown(container.querySelector('.wz-backdrop')!)
    expect(onClose).toHaveBeenCalledTimes(3)
    expect(h.createSet).not.toHaveBeenCalled()
  })

  it('lets a passed step be clicked in New, and every step in Edit', () => {
    const { unmount } = render(<ReplayWizard onClose={() => undefined} />)
    expect((screen.getByRole('button', { name: '2. Sources' }) as HTMLButtonElement).disabled).toBe(true)
    next()
    expect((screen.getByRole('button', { name: '1. Name' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: '3. Output' }) as HTMLButtonElement).disabled).toBe(true)
    unmount()
    render(<ReplayWizard edit={editSet()} onClose={() => undefined} />)
    expect((screen.getByRole('button', { name: '3. Output' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '1. Name' }))
    expect(screen.getByText('Name')).toBeTruthy()
    expect(screen.queryByText('Without a name, the replay runs once and is not saved.')).toBeNull()
  })
})

describe('step 1', () => {
  it('goes on with an empty name in New, Enter too', () => {
    render(<ReplayWizard onClose={() => undefined} />)
    expect(nextBtn().disabled).toBe(false)
    fireEvent.keyDown(screen.getByPlaceholderText('Saturday match'), { key: 'Enter' })
    expect(screen.getByPlaceholderText('Find a source')).toBeTruthy()
  })
  it('does not in Edit while the name is empty', () => {
    render(<ReplayWizard edit={editSet()} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: '1. Name' }))
    fireEvent.change(screen.getByPlaceholderText('Saturday match'), { target: { value: ' ' } })
    expect(nextBtn().disabled).toBe(true)
  })
})

describe('step 2', () => {
  const open = () => {
    render(<ReplayWizard onClose={() => undefined} />)
    next()
  }

  it('lists the sources by production without program flows, with frame rate or No signal', () => {
    open()
    expect(screen.queryByText('PGM')).toBeNull()
    expect(screen.getByText('Camera 1')).toBeTruthy()
    expect(screen.getByText('No signal')).toBeTruthy()
    expect(screen.getByText('60 fps')).toBeTruthy()
    const pills = screen.getAllByRole('button').map((b) => b.textContent)
    expect(pills.slice(pills.indexOf('All'), pills.indexOf('All') + 3)).toEqual(['All', 'Match day', 'Studio show'])
  })

  it('narrows by search on source and production name together with the filter, and says when nothing matches', () => {
    open()
    fireEvent.change(screen.getByPlaceholderText('Find a source'), { target: { value: 'MATCH' } })
    expect(screen.queryByText('Lone')).toBeNull()
    expect(screen.getByText('Camera 2')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Find a source'), { target: { value: 'camera 1' } })
    expect(screen.queryByText('Camera 2')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Studio show' }))
    expect(screen.getByText('No source matches.')).toBeTruthy()
  })

  it('Add all and Clear act on the shown rows of a group, and the count follows', () => {
    open()
    expect(nextBtn().disabled).toBe(true)
    fireEvent.change(screen.getByPlaceholderText('Find a source'), { target: { value: 'camera 1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add all' }))
    expect(screen.getByText('1 selected')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Find a source'), { target: { value: '' } })
    expect(screen.getAllByRole('button', { name: 'Add all' }).length).toBe(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Add all' })[0]!)
    expect(screen.getByText('2 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByText('0 selected')).toBeTruthy()
  })

  it('disables Next for streams recorded at different times, with the line', () => {
    h.streams = [stream('x', 'X', { startedAt: 0, endedAt: 10 }), stream('y', 'Y', { startedAt: 20, endedAt: 30 })]
    open()
    tick('X')
    expect(nextBtn().disabled).toBe(false)
    tick('Y')
    expect(screen.getByText('These were not recorded at the same time.')).toBeTruthy()
    expect(nextBtn().disabled).toBe(true)
  })

  it('lets streams that are still being recorded through, even when one has only just started', () => {
    const ahead = Date.now() + 5_000
    h.streams = [stream('x', 'X', { startedAt: ahead - 1000, endedAt: null }), stream('y', 'Y', { startedAt: ahead, endedAt: null })]
    open()
    tick('X')
    tick('Y')
    expect(screen.queryByText('These were not recorded at the same time.')).toBeNull()
    expect(nextBtn().disabled).toBe(false)
  })

  it('disables Next above 14 sources, with the line', () => {
    h.streams = Array.from({ length: 15 }, (_, i) => stream(`s${i}`, `Src ${i}`))
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Add all' }))
    expect(screen.getByText('15 selected')).toBeTruthy()
    expect(screen.getByText('A replay has at most 14 sources.')).toBeTruthy()
    expect(nextBtn().disabled).toBe(true)
    tick('Src 14')
    expect(nextBtn().disabled).toBe(false)
  })

  it('Edit ticks the replay sources; a tags replay says how it was picked', () => {
    render(<ReplayWizard edit={editSet({ selector: { kind: 'tags', tags: ['openlive-production=p1', 'openlive-role=iso'] } })} onClose={() => undefined} />)
    expect(screen.getByText('Picked by tags: openlive-production=p1, openlive-role=iso')).toBeTruthy()
    expect(screen.getByText('2 selected')).toBeTruthy()
  })
})

describe('step 3', () => {
  const open = () => {
    render(<ReplayWizard onClose={() => undefined} />)
    next()
    tick('Camera 1')
    next()
  }

  it('shows saved srt outputs only; a click fills the field and lights the button', () => {
    open()
    expect(screen.queryByRole('button', { name: 'Bad' })).toBeNull()
    const pill = screen.getByRole('button', { name: 'Replay 1' })
    expect(pill.getAttribute('title')).toBe('srt://h:1')
    expect(pill.className).not.toContain('on')
    fireEvent.click(pill)
    expect((screen.getByPlaceholderText('srt://…') as HTMLInputElement).value).toBe('srt://h:1')
    expect(pill.className).toContain('on')
  })

  it('a bad address shows the amber line and disables the finish button', () => {
    open()
    fireEvent.change(screen.getByPlaceholderText('srt://…'), { target: { value: 'http://x' } })
    expect(screen.getByText('Use an address starting with srt://')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Start replay' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('the finish button', () => {
  const fill = (name: string, out: string) => {
    if (name) fireEvent.change(screen.getByPlaceholderText('Saturday match'), { target: { value: name } })
    next()
    tick('Camera 2')
    tick('Camera 1')
    next()
    if (out) fireEvent.change(screen.getByPlaceholderText('srt://…'), { target: { value: out } })
  }

  it('Create replay saves a listed replay with its output, streams in the list order, and does not start it', async () => {
    const onClose = vi.fn()
    render(<ReplayWizard onClose={onClose} />)
    fill('Cup', 'srt://h:1')
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(h.createSet).toHaveBeenCalledWith('Cup', { kind: 'endpoints', flowIds: ['a', 'b'] }, true, 'c2', 'srt://h:1')
    expect(h.start).not.toHaveBeenCalled()
  })

  it('Start replay without a name saves it unlisted, starts it with the output and opens the replay page', async () => {
    render(<ReplayWizard onClose={() => undefined} />)
    fill('', 'srt://h:2')
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeTruthy()
    await waitFor(() => expect(window.location.hash).toBe('#/replay/rs-new'))
    const [name, sel, saved, conn, out] = h.createSet.mock.calls[0]!
    expect(name).toMatch(/^Replay \d\d:\d\d$/)
    expect([sel, saved, conn, out]).toEqual([{ kind: 'endpoints', flowIds: ['a', 'b'] }, false, 'c2', 'srt://h:2'])
    expect(h.start).toHaveBeenCalledWith('rs-new', 'srt://h:2')
  })

  it('lists why a refused start was refused, and any other error, above the foot', async () => {
    h.start.mockRejectedValueOnce(new StartRefused('no', { ok: false, problems: ['Not enough footage'], cameras: [] }))
    render(<ReplayWizard onClose={() => undefined} />)
    fill('', '')
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Not enough footage')
    h.start.mockRejectedValueOnce(new Error('gateway down'))
    fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('gateway down'))
  })

  it('Save sends only what changed, and null when the output is emptied', async () => {
    const onSaved = vi.fn()
    render(<ReplayWizard edit={editSet({ outputUri: 'srt://h:1' })} onClose={() => undefined} onSaved={onSaved} />)
    fireEvent.click(screen.getByRole('button', { name: '3. Output' }))
    fireEvent.change(screen.getByPlaceholderText('srt://…'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(h.updateSet).toHaveBeenCalledWith('rs-1', { outputUri: null }))
    expect(onSaved).toHaveBeenCalledWith({ id: 'rs-1', sourcesOrOutputChanged: true })
  })

  it('Save sends the new selector when the ticks changed, and the name when renamed', async () => {
    render(<ReplayWizard edit={editSet()} onClose={() => undefined} />)
    tick('Camera 2')
    fireEvent.click(screen.getByRole('button', { name: '1. Name' }))
    fireEvent.change(screen.getByPlaceholderText('Saturday match'), { target: { value: 'Final' } })
    fireEvent.click(screen.getByRole('button', { name: '3. Output' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(h.updateSet).toHaveBeenCalledWith('rs-1', { name: 'Final', selector: { kind: 'endpoints', flowIds: ['a', 'b'] } }))
  })

  it('a tags replay whose ticks were not changed keeps its tags', async () => {
    const sel = { kind: 'tags' as const, tags: ['openlive-production=p1', 'openlive-role=iso'] }
    render(<ReplayWizard edit={editSet({ selector: sel })} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: '3. Output' }))
    fireEvent.change(screen.getByPlaceholderText('srt://…'), { target: { value: 'srt://h:9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(h.updateSet).toHaveBeenCalledWith('rs-1', { outputUri: 'srt://h:9' }))
    expect(h.updateSet.mock.calls[0]![1]).not.toHaveProperty('selector')
  })

  it('stays within the dialog', () => {
    render(<ReplayWizard onClose={() => undefined} />)
    expect(within(screen.getByRole('dialog')).getByText('1. Name')).toBeTruthy()
  })
})

describe('the graphics choice', () => {
  const menu = (n: number) => screen.getByRole('combobox', { name: `DSK ${n}` }) as HTMLSelectElement

  it('shows the saved choice after a reload and saves a change', async () => {
    render(<ReplayWizard edit={editSet({ dsk1: 'gfx-1' })} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: '3. Output' }))
    expect(await screen.findAllByRole('option', { name: 'Score bug' })).toHaveLength(2)
    expect(menu(1).value).toBe('gfx-1')
    expect(menu(2).value).toBe('')
    fireEvent.change(menu(1), { target: { value: '' } })
    fireEvent.change(menu(2), { target: { value: 'gfx-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(h.updateSet).toHaveBeenCalledWith('rs-1', { dsk1: null, dsk2: 'gfx-1' }))
  })

  it('saves the choice with a new replay', async () => {
    render(<ReplayWizard onClose={() => undefined} />)
    fireEvent.change(screen.getByPlaceholderText('Saturday match'), { target: { value: 'Cup' } })
    next()
    tick('Camera 1')
    next()
    await screen.findAllByRole('option', { name: 'Score bug' })
    fireEvent.change(menu(1), { target: { value: 'gfx-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    await waitFor(() => expect(h.createSet).toHaveBeenCalledWith('Cup', { kind: 'endpoints', flowIds: ['a'] }, true, 'c2', undefined, { dsk1: 'gfx-1' }))
  })

  it('locks the menus while the replay runs and says why', () => {
    render(<ReplayWizard edit={editSet()} running onClose={() => undefined} />)
    next() // an Edit opens on Sources
    expect(menu(1).disabled).toBe(true)
    expect(menu(2).disabled).toBe(true)
    expect(screen.getByText(/locked while the replay runs/)).toBeTruthy()
  })
})
