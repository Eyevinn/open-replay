import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ productions: vi.fn(), tryOut: vi.fn() }))
const store = vi.hoisted(() => ({ createSet: vi.fn() }))
vi.mock('../lib/replaySetsApi', () => ({ replaySetsApi: { productions: api.productions, tryOut: api.tryOut } }))
vi.mock('../state/store', () => ({ useData: () => ({ store: { streams: [{ id: 's1', label: 'A', tags: { replay_group: 'Final' } }] } }), actions: { createSet: store.createSet } }))

import { NewReplay } from './NewReplay'

const ok = { ok: true, problems: [], cameras: [{ key: 'video_in_0', label: 'Cam A', flowId: 'f-a', ok: true, width: 1280, height: 720 }] }

beforeEach(() => {
  api.productions.mockReset().mockResolvedValue([{ id: 'prod-1', name: 'Cup final', status: 'active' }])
  api.tryOut.mockReset().mockResolvedValue(ok)
  store.createSet.mockReset().mockResolvedValue('rs-7')
  window.location.hash = '#/groups/new'
})
afterEach(cleanup)

const choose = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('a replay from an Open Live production', () => {
  it('lists the productions, finds the cameras of the chosen one, and saves it under the production name', async () => {
    render(<NewReplay />)
    await screen.findByRole('option', { name: 'Cup final (active)' })
    expect((screen.getByRole('button', { name: 'Find cameras' }) as HTMLButtonElement).disabled).toBe(true)
    choose(/^Production/, 'prod-1')
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    expect(await screen.findByText('Cam A')).toBeTruthy()
    expect(api.tryOut).toHaveBeenCalledWith({ kind: 'production', productionId: 'prod-1' })
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    await waitFor(() => expect(store.createSet).toHaveBeenCalledWith('Cup final', { kind: 'production', productionId: 'prod-1' }))
    await waitFor(() => expect(window.location.hash).toBe('#/groups/rs-7'))
  })

  it('says so when Open Live cannot be read', async () => {
    api.productions.mockRejectedValue(new Error('Open Live could not be read: 503'))
    render(<NewReplay />)
    expect(await screen.findByText(/Open Live could not be read: Open Live could not be read: 503/)).toBeTruthy()
  })
})

describe('a replay from a tag or from stream ids', () => {
  it('needs a key=value tag before it can look', () => {
    render(<NewReplay />)
    choose(/^Cameras come from/, 'tag')
    const find = screen.getByRole('button', { name: 'Find cameras' }) as HTMLButtonElement
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'no equals sign' } })
    expect(find.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'replay_group=Final' } })
    expect(find.disabled).toBe(false)
  })

  it('reads one flow id per line', async () => {
    render(<NewReplay />)
    choose(/^Cameras come from/, 'endpoints')
    fireEvent.change(screen.getByLabelText('TAMS flow ids, one per line'), { target: { value: 'f-a\nf-b\n' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    await waitFor(() => expect(api.tryOut).toHaveBeenCalledWith({ kind: 'endpoints', flowIds: ['f-a', 'f-b'] }))
  })
})

describe('what was found', () => {
  it('shows a failing camera, still lets the replay be saved, and says it will not start', async () => {
    api.tryOut.mockResolvedValue({ ok: false, problems: [], cameras: [{ key: 'video_in_0', label: 'Cam A', flowId: 'f-a', ok: false, reason: 'no_footage', message: 'The stream has no recording yet.' }] })
    render(<NewReplay />)
    choose(/^Cameras come from/, 'tag')
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'replay_group=Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    expect(await screen.findByText('The stream has no recording yet.')).toBeTruthy()
    expect(screen.getByText(/will not start until every camera above passes/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Create replay' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('forgets what it found when the selector changes', async () => {
    render(<NewReplay />)
    choose(/^Cameras come from/, 'tag')
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'replay_group=Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    await screen.findByText('Cam A')
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'replay_group=Other' } })
    expect(screen.queryByText('Cam A')).toBeNull()
  })

  it('asks for a name when a tag replay has none, and shows an API refusal', async () => {
    render(<NewReplay />)
    choose(/^Cameras come from/, 'tag')
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'replay_group=Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    expect(await screen.findByText('Give the replay a name.')).toBeTruthy()
    expect(store.createSet).not.toHaveBeenCalled()
    store.createSet.mockRejectedValue(new Error('503'))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    expect(await screen.findByText('503')).toBeTruthy()
  })
})
