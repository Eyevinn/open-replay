import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ tryOut: vi.fn() }))
const store = vi.hoisted(() => ({ createSet: vi.fn() }))
vi.mock('../lib/replaySetsApi', () => ({ replaySetsApi: { tryOut: api.tryOut } }))
vi.mock('../state/store', () => ({ useData: () => ({ store: { streams: [{ id: 's1', label: 'A', tags: { replay_group: 'Final' } }, { id: 's2', label: 'Cup final – Cam 1', tags: { 'openlive-production': 'p1', 'openlive-role': 'iso' } }, { id: 's3', label: 'Cup final – PGM', tags: { 'openlive-production': 'p1', 'openlive-role': 'pgm' } }, { id: 's4', label: 'Old', tags: { production: 'old' } }] } }), actions: { createSet: store.createSet } }))

import { setReplayFlowIds, setReplayPrefill } from '../lib/productionTags'
import { NewReplay } from './NewReplay'

const ok = { ok: true, problems: [], cameras: [{ key: 'video_in_0', label: 'Cam A', flowId: 'f-a', ok: true, width: 1280, height: 720 }] }

beforeEach(() => {
  api.tryOut.mockReset().mockResolvedValue(ok)
  store.createSet.mockReset().mockResolvedValue('rs-7')
  window.location.hash = '#/groups/new'
})
afterEach(cleanup)

const choose = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('a replay from a tag', () => {
  it('starts on the tag, finds the cameras, and saves it under the name given', async () => {
    render(<NewReplay />)
    expect((screen.getByRole('button', { name: 'Find cameras' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('option', { name: /Open Live/ })).toBeNull()
    fireEvent.change(screen.getByLabelText(/^Tags, one per line/), { target: { value: 'production=prod-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    expect(await screen.findByText('Cam A')).toBeTruthy()
    expect(api.tryOut).toHaveBeenCalledWith({ kind: 'tags', tags: ['production=prod-1'] })
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    expect(await screen.findByText('Give the replay a name.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Cup final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    await waitFor(() => expect(store.createSet).toHaveBeenCalledWith('Cup final', { kind: 'tags', tags: ['production=prod-1'] }))
    await waitFor(() => expect(window.location.hash).toBe('#/groups/rs-7'))
  })
})

describe('a replay from a tag or from stream ids, the tag field and the ids field', () => {
  it('needs a key=value tag before it can look', () => {
    render(<NewReplay />)
    const find = screen.getByRole('button', { name: 'Find cameras' }) as HTMLButtonElement
    fireEvent.change(screen.getByLabelText(/^Tags, one per line/), { target: { value: 'no equals sign' } })
    expect(find.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/^Tags, one per line/), { target: { value: 'replay_group=Final' } })
    expect(find.disabled).toBe(false)
  })

  it('sends several tags, one per line, and takes at most four', async () => {
    render(<NewReplay />)
    const find = screen.getByRole('button', { name: 'Find cameras' }) as HTMLButtonElement
    const box = screen.getByLabelText(/^Tags, one per line/)
    fireEvent.change(box, { target: { value: 'openlive-production=p1\nopenlive-role=iso\n' } })
    expect(find.disabled).toBe(false)
    fireEvent.click(find)
    await waitFor(() => expect(api.tryOut).toHaveBeenCalledWith({ kind: 'tags', tags: ['openlive-production=p1', 'openlive-role=iso'] }))
    fireEvent.change(box, { target: { value: 'a=1\nb=2\nc=3\nd=4\ne=5' } })
    expect(find.disabled).toBe(true)
    fireEvent.change(box, { target: { value: 'a=1\nnot a tag' } })
    expect(find.disabled).toBe(true)
  })

  it('reads one flow id per line', async () => {
    render(<NewReplay />)
    choose(/^Cameras come from/, 'endpoints')
    fireEvent.change(screen.getByLabelText('TAMS flow ids, one per line'), { target: { value: 'f-a\nf-b\n' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    await waitFor(() => expect(api.tryOut).toHaveBeenCalledWith({ kind: 'endpoints', flowIds: ['f-a', 'f-b'] }))
  })
})

describe('a replay made from the Streams page', () => {
  it('starts with the tags it was handed', () => {
    setReplayPrefill(['openlive-production=p1', 'openlive-role=iso'])
    render(<NewReplay />)
    expect((screen.getByLabelText(/^Tags, one per line/) as HTMLTextAreaElement).value).toBe('openlive-production=p1\nopenlive-role=iso')
    expect((screen.getByRole('button', { name: 'Find cameras' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('streams handed over by id', () => {
  it('starts on streams by id with the ids listed, and looks them up as named flows', async () => {
    setReplayFlowIds(['f-a', 'f-b'])
    render(<NewReplay />)
    expect((screen.getByLabelText(/^Cameras come from/) as HTMLSelectElement).value).toBe('endpoints')
    expect((screen.getByLabelText('TAMS flow ids, one per line') as HTMLTextAreaElement).value).toBe('f-a\nf-b')
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    await waitFor(() => expect(api.tryOut).toHaveBeenCalledWith({ kind: 'endpoints', flowIds: ['f-a', 'f-b'] }))
  })

  it('says how long the cameras have footage together', async () => {
    api.tryOut.mockResolvedValue({ ...ok, overlapMs: 750_000 })
    render(<NewReplay />)
    fireEvent.change(screen.getByLabelText(/^Tags, one per line/), { target: { value: 'replay_group=Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    expect(await screen.findByText('All cameras have footage for 12 min 30 s together.')).toBeTruthy()
  })
})

describe('choosing a production', () => {
  const box = () => screen.getByLabelText(/^Tags, one per line/) as HTMLTextAreaElement
  const pick = (v: string) => fireEvent.change(screen.getByLabelText('Production'), { target: { value: v } })

  it('lists the productions by name and id, and fills the tags box with the capture tags', () => {
    render(<NewReplay />)
    expect(screen.getByRole('option', { name: 'Cup final · p1 (1)' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'old (1)' })).toBeTruthy()
    pick('openlive-production=p1')
    expect(box().value).toBe('openlive-production=p1\nopenlive-role=iso')
    pick('production=old')
    expect(box().value).toBe('production=old')
    pick('')
    expect(box().value).toBe('')
  })

  it('shows the production a handed-over replay was made from, and drops the choice when the tags are edited', () => {
    setReplayPrefill(['openlive-production=p1', 'openlive-role=iso'])
    render(<NewReplay />)
    expect((screen.getByLabelText('Production') as HTMLSelectElement).value).toBe('openlive-production=p1')
    fireEvent.change(box(), { target: { value: 'openlive-production=p1' } })
    expect((screen.getByLabelText('Production') as HTMLSelectElement).value).toBe('')
  })

  it('keeps the tags in the store behind a link', () => {
    render(<NewReplay />)
    expect(screen.queryByRole('button', { name: 'replay_group=Final' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show the tags in the store' }))
    fireEvent.click(screen.getByRole('button', { name: 'replay_group=Final' }))
    expect(box().value).toBe('replay_group=Final')
  })
})

describe('what was found', () => {
  it('shows a failing camera, still lets the replay be saved, and says it will not start', async () => {
    api.tryOut.mockResolvedValue({ ok: false, problems: [], cameras: [{ key: 'video_in_0', label: 'Cam A', flowId: 'f-a', ok: false, reason: 'no_footage', message: 'The stream has no recording yet.' }] })
    render(<NewReplay />)
    choose(/^Cameras come from/, 'tags')
    fireEvent.change(screen.getByLabelText(/^Tags, one per line/), { target: { value: 'replay_group=Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    expect(await screen.findByText('The stream has no recording yet.')).toBeTruthy()
    expect(screen.getByText(/will not start until every camera above passes/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Create replay' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('forgets what it found when the selector changes', async () => {
    render(<NewReplay />)
    choose(/^Cameras come from/, 'tags')
    fireEvent.change(screen.getByLabelText(/^Tags, one per line/), { target: { value: 'replay_group=Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find cameras' }))
    await screen.findByText('Cam A')
    fireEvent.change(screen.getByLabelText(/^Tags, one per line/), { target: { value: 'replay_group=Other' } })
    expect(screen.queryByText('Cam A')).toBeNull()
  })

  it('asks for a name when a tag replay has none, and shows an API refusal', async () => {
    render(<NewReplay />)
    choose(/^Cameras come from/, 'tags')
    fireEvent.change(screen.getByLabelText(/^Tags, one per line/), { target: { value: 'replay_group=Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    expect(await screen.findByText('Give the replay a name.')).toBeTruthy()
    expect(store.createSet).not.toHaveBeenCalled()
    store.createSet.mockRejectedValue(new Error('503'))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Final' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create replay' }))
    expect(await screen.findByText('503')).toBeTruthy()
  })
})
