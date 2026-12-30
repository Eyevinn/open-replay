import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  sets: [] as unknown[],
  status: 'ok',
  streams: [] as unknown[],
  storeStatus: 'ok',
  outputs: [] as unknown[],
  connections: [] as unknown[],
  connectionId: 'default',
  deleteSet: vi.fn(),
  updateSet: vi.fn(),
  running: vi.fn(),
  stop: vi.fn(),
  start: vi.fn(),
}))
vi.mock('../state/store', () => ({
  useData: () => ({ sets: h.sets, setsState: { status: h.status, error: 'down' }, store: { status: h.storeStatus, streams: h.streams }, outputs: h.outputs, connections: h.connections, connectionId: h.connectionId }),
  actions: { deleteSet: h.deleteSet, createSet: vi.fn(), updateSet: h.updateSet },
}))
vi.mock('../lib/replaySetsApi', async (orig) => ({ ...(await orig<typeof import('../lib/replaySetsApi')>()), startReplay: h.start }))

vi.mock('../lib/graphicsApi', () => ({ graphicsApi: { list: vi.fn(async () => [{ id: 'gfx-1', name: 'Score bug', address: 'https://graphics.test/score' }]) } }))

vi.mock('../lib/replayApi', () => ({ runningReplays: h.running, stopReplay: h.stop }))

import { StartRefused } from '../lib/replaySetsApi'
import { Groups, selectorSummary } from './Groups'

const stream = (id: string, label: string, over: Record<string, unknown> = {}) => ({ id, label, tags: {}, format: '1080p50', hasAudio: false, startedAt: 0, endedAt: null, lagMs: 0, ...over })

const set = (id: string, name: string, selector: unknown) => ({ id, name, gateway: 'tams.test', selector, cameras: {}, createdAt: '' })

beforeEach(() => {
  h.sets = [set('rs-1', 'Cup final', { kind: 'endpoints', flowIds: ['f1', 'f2'] }), set('rs-2', 'Wides', { kind: 'tags', tags: ['a=b'] })]
  h.status = 'ok'
  h.streams = [stream('f1', 'Cam 1'), stream('f2', 'Cam 2', { endedAt: 9 }), stream('t1', 'Wide', { tags: { a: 'b' }, format: '1080p60' })]
  h.storeStatus = 'ok'
  h.outputs = []
  h.connections = [{ id: 'default', name: 'Default' }, { id: 'c2', name: 'Arena store' }]
  h.connectionId = 'default'
  h.start.mockReset().mockResolvedValue({ running: false })
  h.updateSet.mockReset().mockResolvedValue(undefined)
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
    expect(screen.getByText('Cam 1')).toBeTruthy()
    expect(screen.getByText('Wide')).toBeTruthy()
    expect(selectorSummary({ kind: 'tags', tags: ['a=b', 'c=d'] })).toBe('Sources tagged a=b and c=d')
  })

  it('opens the wizard on step 1 from + New replay and from the empty state', () => {
    render(<Groups />)
    fireEvent.click(screen.getByRole('button', { name: /New replay/ }))
    expect(screen.getByRole('dialog', { name: 'New replay' })).toBeTruthy()
    expect(screen.getByPlaceholderText('Saturday match')).toBeTruthy()
    cleanup()
    h.sets = []
    render(<Groups />)
    expect(screen.getByText('No replays yet')).toBeTruthy()
    expect(screen.getByText('Make one to start replaying.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '+ New replay' }))
    expect(screen.getByRole('dialog', { name: 'New replay' })).toBeTruthy()
  })

  it('opens the wizard from the address #/groups/new and goes to #/groups', () => {
    window.location.hash = '#/groups/new'
    render(<Groups openNew />)
    expect(screen.getByRole('dialog', { name: 'New replay' })).toBeTruthy()
    expect(window.location.hash).toBe('#/groups')
  })

  it('Edit opens the wizard on step 2 with the replay\'s sources ticked', () => {
    render(<Groups />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!)
    expect(screen.getByRole('dialog', { name: 'Edit replay' })).toBeTruthy()
    expect(screen.getByPlaceholderText('Find a source')).toBeTruthy()
    expect(screen.getByText('2 selected')).toBeTruthy()
  })

  it('Edit on a running replay has the graphics menus disabled, and on a stopped one enabled', async () => {
    h.running.mockResolvedValue(['rs-1'])
    render(<Groups />)
    await screen.findByText('Running')
    const menus = () => {
      fireEvent.click(screen.getByRole('button', { name: '3. Output' }))
      return [1, 2].map((n) => screen.getByLabelText(`DSK ${n}`) as HTMLSelectElement)
    }
    // The running replay is listed first.
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!)
    expect(menus().map((m) => m.disabled)).toEqual([true, true])
    cleanup()
    render(<Groups />)
    await screen.findByText('Running')
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]!)
    expect(menus().map((m) => m.disabled)).toEqual([false, false])
  })

  it('says changes apply the next time a running replay starts, after an edit changed its output, until it stops', async () => {
    h.running.mockResolvedValue(['rs-1'])
    render(<Groups />)
    await screen.findByText('Running')
    expect(screen.queryByText('Changes apply the next time it starts.')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!)
    fireEvent.click(screen.getByRole('button', { name: '3. Output' }))
    fireEvent.change(screen.getByPlaceholderText('srt://…'), { target: { value: 'srt://h:3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Changes apply the next time it starts.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop replay' }))
    fireEvent.click(within(screen.getByRole('group', { name: 'Stop replay question' })).getByRole('button', { name: 'Stop replay' }))
    await waitFor(() => expect(screen.queryByText('Changes apply the next time it starts.')).toBeNull())
  })

  it('asks before deleting, then deletes through the store', async () => {
    render(<Groups />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Cup final' }))
    expect(h.deleteSet).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: 'Delete Cup final? The recordings stay.' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete replay' }))
    await waitFor(() => expect(h.deleteSet).toHaveBeenCalledWith('rs-1'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('keeps the replay when the dialog is dismissed', () => {
    render(<Groups />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Cup final' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(h.deleteSet).not.toHaveBeenCalled()
  })

  it('shows on the card why a delete failed, and keeps the card', async () => {
    h.deleteSet.mockRejectedValue(new Error('Strom could not be reached: down'))
    render(<Groups />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Cup final' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete replay' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Strom could not be reached: down')
    expect(alert.closest('article')?.textContent).toContain('Cup final')
  })

  it('says so when the replays cannot be read', () => {
    h.status = 'error'
    render(<Groups />)
    expect(screen.getByText(/could not be read: down/)).toBeTruthy()
  })
})

describe('selectorSummary', () => {
  it('says what each kind of selector means', () => {
    expect(selectorSummary({ kind: 'endpoints', flowIds: ['a'] })).toBe('1 named source')
    expect(selectorSummary({ kind: 'endpoints', flowIds: ['a', 'b'] })).toBe('2 named sources')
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
    expect(screen.getByText('No replays yet')).toBeTruthy()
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
    const question = () => within(container.querySelector('.confirm-row') as HTMLElement)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Stop replay' }))[0]!)
    expect(h.stop).not.toHaveBeenCalled()
    fireEvent.click(question().getByRole('button', { name: 'Keep' }))
    expect(container.querySelector('.confirm-row')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop replay' })[0]!)
    fireEvent.click(question().getByRole('button', { name: 'Stop replay' }))
    await waitFor(() => expect(h.stop).toHaveBeenCalledWith('rs-1'))
    await waitFor(() => expect(screen.getAllByText('Running')).toHaveLength(1))
  })

  it('keeps the button row as it is while the question is open, and puts the question after it', async () => {
    h.running.mockResolvedValue(['rs-1'])
    const { container } = render(<Groups />)
    const btn = await screen.findByRole('button', { name: 'Stop replay' })
    const acts = container.querySelector('.card-acts') as HTMLElement
    const before = acts.innerHTML.replace(/ class="on"| aria-pressed="\w+"/g, '')
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(btn)
    const row = container.querySelector('.confirm-row') as HTMLElement
    expect(row).toBeTruthy()
    expect(acts.contains(row)).toBe(false)
    expect(acts.nextElementSibling).toBe(row)
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.className).toContain('on')
    const inActs = within(acts)
    for (const n of ['Open replay', 'Edit', 'Stop replay']) expect(inActs.getByRole('button', { name: n })).toBeTruthy()
    expect(inActs.getByRole('button', { name: 'Delete Cup final' })).toBeTruthy()
    expect(acts.innerHTML.replace(/ class="on"| aria-pressed="\w+"/g, '')).toBe(before)
    expect(within(row).getByText('Stop this replay? Its output ends.')).toBeTruthy()
  })

  it('closes the question on a second click of Stop replay', async () => {
    h.running.mockResolvedValue(['rs-1'])
    const { container } = render(<Groups />)
    const btn = await screen.findByRole('button', { name: 'Stop replay' })
    fireEvent.click(btn)
    expect(container.querySelector('.confirm-row')).toBeTruthy()
    fireEvent.click(btn)
    expect(container.querySelector('.confirm-row')).toBeNull()
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(h.stop).not.toHaveBeenCalled()
  })

  it('stops every running replay after one question', async () => {
    h.running.mockResolvedValue(['rs-1', 'rs-2'])
    const { container } = render(<Groups />)
    const all = await screen.findByRole('button', { name: 'Stop all running (2)' })
    expect(all.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(all)
    expect(h.stop).not.toHaveBeenCalled()
    expect(all.getAttribute('aria-pressed')).toBe('true')
    expect(all.className).toContain('on')
    expect(container.querySelector('.confirm-row')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop all' }))
    await waitFor(() => expect(h.stop).toHaveBeenCalledTimes(2))
    expect(h.stop.mock.calls.map((c) => c[0]).sort()).toEqual(['rs-1', 'rs-2'])
    await waitFor(() => expect(screen.queryByText('Running')).toBeNull())
  })

  it('closes the Stop all question on a second click and on Keep', async () => {
    h.running.mockResolvedValue(['rs-1'])
    const { container } = render(<Groups />)
    const all = await screen.findByRole('button', { name: 'Stop all running (1)' })
    fireEvent.click(all)
    fireEvent.click(all)
    expect(container.querySelector('.confirm-row')).toBeNull()
    fireEvent.click(all)
    fireEvent.click(within(container.querySelector('.confirm-row') as HTMLElement).getByRole('button', { name: 'Keep' }))
    expect(container.querySelector('.confirm-row')).toBeNull()
    expect(h.stop).not.toHaveBeenCalled()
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

describe('a replay card', () => {
  const cardOf = (name: string) => screen.getByRole('heading', { name }).closest('article') as HTMLElement

  it('lists the sources with lamps, No signal and Not found', () => {
    h.sets = [set('rs-1', 'Cup final', { kind: 'endpoints', flowIds: ['f1', 'f2', 'gone'] })]
    render(<Groups />)
    const card = within(cardOf('Cup final'))
    expect(card.getByText('50 fps')).toBeTruthy()
    expect(card.getByText('No signal')).toBeTruthy()
    expect(card.getByText('Not found')).toBeTruthy()
    expect(card.queryByText('No sources found')).toBeNull()
    expect(cardOf('Cup final').querySelectorAll('.lamp.on')).toHaveLength(1)
    expect(cardOf('Cup final').querySelectorAll('.lamp')).toHaveLength(3)
  })

  it('shows a frame rate that differs from the others in amber', () => {
    h.streams = [stream('a', 'A', { tags: { g: '1' } }), stream('b', 'B', { tags: { g: '1' } }), stream('c', 'C', { tags: { g: '1' }, format: '1080p60' })]
    h.sets = [set('rs-1', 'Cup final', { kind: 'tags', tags: ['g=1'] })]
    render(<Groups />)
    expect(screen.getByText('60 fps').className).toContain('odd')
    expect(screen.getAllByText('50 fps').every((e) => !e.className.includes('odd'))).toBe(true)
  })

  it('says No sources found and disables Open replay when the store finds none, also when every named stream is missing', () => {
    h.sets = [set('rs-1', 'Training', { kind: 'tags', tags: ['none=here'] }), set('rs-2', 'Gone', { kind: 'endpoints', flowIds: ['x1'] })]
    render(<Groups />)
    expect(within(cardOf('Training')).getByText('No sources found')).toBeTruthy()
    expect((within(cardOf('Training')).getByRole('button', { name: /Open replay/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(cardOf('Gone')).getByText('No sources found')).toBeTruthy()
    expect(within(cardOf('Gone')).getByText('Not found')).toBeTruthy()
    expect((within(cardOf('Gone')).getByRole('button', { name: /Open replay/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('says where the sources are when the replay is on another store', () => {
    h.sets = [{ ...set('rs-1', 'Cup final', { kind: 'tags', tags: ['a=b'] }), connectionId: 'c2' }]
    render(<Groups />)
    expect(within(cardOf('Cup final')).getByText('Sources on Arena store')).toBeTruthy()
    expect(screen.queryByText('Wide')).toBeNull()
  })

  it('shows the output: a saved output by name, else the address, else None', () => {
    h.outputs = [{ id: 'o1', name: 'Slot 1', uri: 'srt://127.0.0.1:5031' }]
    h.sets = [
      { ...set('rs-1', 'A', { kind: 'tags', tags: ['a=b'] }), outputUri: 'srt://127.0.0.1:5031' },
      { ...set('rs-2', 'B', { kind: 'tags', tags: ['a=b'] }), outputUri: 'srt://elsewhere:9' },
      set('rs-3', 'C', { kind: 'tags', tags: ['a=b'] }),
    ]
    render(<Groups />)
    expect(within(cardOf('A')).getByText('Slot 1')).toBeTruthy()
    expect(within(cardOf('B')).getByText('srt://elsewhere:9').className).toContain('mono')
    expect(cardOf('C').querySelector('.out-line')!.textContent).toBe('Output: None')
  })

  it('lists running replays first', async () => {
    h.running.mockResolvedValue(['rs-2'])
    render(<Groups />)
    await screen.findByText('Running')
    expect(screen.getAllByRole('heading', { level: 2 }).map((e) => e.textContent)).toEqual(['Wides', 'Cup final'])
  })
})

describe('Open replay', () => {
  const open = (name: string) => fireEvent.click(within(screen.getByRole('heading', { name }).closest('article') as HTMLElement).getByRole('button', { name: /Open replay|Starting/ }))

  it('starts a stopped replay with its saved output, then opens the page', async () => {
    h.sets = [{ ...set('rs-1', 'Cup final', { kind: 'tags', tags: ['a=b'] }), outputUri: 'srt://127.0.0.1:5031' }]
    let done: (v: unknown) => void = () => {}
    h.start.mockReturnValue(new Promise((r) => (done = r)))
    render(<Groups />)
    await waitFor(() => expect(h.running).toHaveBeenCalled())
    open('Cup final')
    expect(h.start).toHaveBeenCalledWith('rs-1', 'srt://127.0.0.1:5031')
    expect(screen.getByRole('button', { name: 'Starting…' }).hasAttribute('disabled')).toBe(true)
    expect(window.location.hash).toBe('#/groups')
    done({ running: true })
    await waitFor(() => expect(window.location.hash).toBe('#/replay/rs-1'))
  })

  it('starts with no address when the replay has no output', async () => {
    h.sets = [set('rs-1', 'Cup final', { kind: 'tags', tags: ['a=b'] })]
    render(<Groups />)
    open('Cup final')
    await waitFor(() => expect(window.location.hash).toBe('#/replay/rs-1'))
    expect(h.start).toHaveBeenCalledWith('rs-1', undefined)
  })

  it('only opens a running replay, without starting it', async () => {
    h.sets = [set('rs-1', 'Cup final', { kind: 'tags', tags: ['a=b'] })]
    h.running.mockResolvedValue(['rs-1'])
    render(<Groups />)
    await screen.findByText('Running')
    open('Cup final')
    expect(window.location.hash).toBe('#/replay/rs-1')
    expect(h.start).not.toHaveBeenCalled()
  })

  it('lists why a refused start was refused and stays on the page', async () => {
    h.sets = [set('rs-1', 'Cup final', { kind: 'tags', tags: ['a=b'] })]
    h.start.mockRejectedValue(new StartRefused('refused', { ok: false, problems: ['Too many cameras'], cameras: [{ key: 'k', label: 'Wide', flowId: 't1', ok: false, message: 'has no footage' }] }))
    render(<Groups />)
    open('Cup final')
    const list = await screen.findByRole('alert')
    expect(within(list).getByText('Too many cameras')).toBeTruthy()
    expect(within(list).getByText('Wide: has no footage')).toBeTruthy()
    expect(window.location.hash).toBe('#/groups')
    expect(screen.getByRole('button', { name: /Open replay/ }).hasAttribute('disabled')).toBe(false)
  })

  it('shows another error message in the same place', async () => {
    h.sets = [set('rs-1', 'Cup final', { kind: 'tags', tags: ['a=b'] })]
    h.start.mockRejectedValue(new Error('Strom is out of reach'))
    render(<Groups />)
    open('Cup final')
    expect((await screen.findByRole('alert')).textContent).toBe('Strom is out of reach')
    expect(window.location.hash).toBe('#/groups')
  })
})
