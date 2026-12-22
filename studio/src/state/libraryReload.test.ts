// #276: a read of the library asked for while a change or a Save as is on its way is made once they are done, and a late answer does not undo a newer one.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { load, createMark, copyPlaylist } = vi.hoisted(() => ({ load: vi.fn(), createMark: vi.fn(), copyPlaylist: vi.fn() }))
vi.mock('../lib/libraryApi', async (orig) => ({ ...(await orig<typeof import('../lib/libraryApi')>()), libraryApi: { load, createMark, copyPlaylist } }))

import { actions, loadLibrary, useData } from './store'
import { renderHook } from '@testing-library/react'

const library = (...ids: string[]) => ({ marks: ids.map((id) => ({ id, groupId: 'g1', t: '1' })), clips: [], playlists: [] })
const data = () => renderHook(() => useData()).result.current

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { headers: { 'content-type': 'application/json' } })))
  load.mockReset()
  load.mockResolvedValue(library())
})

describe('reading the library on a notice', () => {
  it('is made after the change that is on its way', async () => {
    let saved!: () => void
    createMark.mockReturnValueOnce(new Promise<void>((r) => (saved = r)))
    actions.addMark({ groupId: 'g1', t: '1', at: 0 })
    await loadLibrary()
    expect(load).not.toHaveBeenCalled()
    load.mockResolvedValue(library('from-elsewhere'))
    saved()
    await vi.waitFor(() => expect(data().marks.map((m) => m.id)).toEqual(['from-elsewhere']))
  })

  it('asked for during a Save as is made once, after the copy', async () => {
    let copied!: (v: unknown) => void
    copyPlaylist.mockReturnValueOnce(new Promise((r) => (copied = r)))
    const saving = actions.copyPlaylist('p1', 'Copy')
    await loadLibrary()
    expect(load).not.toHaveBeenCalled()
    copied({ id: 'p2', groupId: 'g1', name: 'Copy', items: [] })
    await saving
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('is not lost when a change finishes while a Save as is still on its way', async () => {
    let copied!: (v: unknown) => void
    let saved!: () => void
    copyPlaylist.mockReturnValueOnce(new Promise((r) => (copied = r)))
    createMark.mockReturnValueOnce(new Promise<void>((r) => (saved = r)))
    const saving = actions.copyPlaylist('p1', 'Copy')
    actions.addMark({ groupId: 'g1', t: '1', at: 0 })
    await loadLibrary()
    saved()
    await actions.settled()
    expect(load).not.toHaveBeenCalled()
    copied({ id: 'p3', groupId: 'g1', name: 'Copy', items: [] })
    await saving
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('a read that answers after a newer one is dropped', async () => {
    await vi.waitFor(() => expect(data().library.status).toBe('ok'))
    let late!: (v: unknown) => void
    load.mockReturnValueOnce(new Promise((r) => (late = r)))
    const older = loadLibrary()
    load.mockResolvedValue(library('new'))
    await loadLibrary()
    late(library('old'))
    await older
    expect(data().marks.map((m) => m.id)).toEqual(['new'])
  })
})
