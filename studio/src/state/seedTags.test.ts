import { afterEach, describe, expect, it, vi } from 'vitest'
import { libraryApi } from '../lib/libraryApi'
import { replaySetsApi } from '../lib/replaySetsApi'
import { actions } from './store'

afterEach(() => vi.restoreAllMocks())

const made = (id: string) => ({ id, name: 'Match', gateway: 'tams.test', selector: { kind: 'tags' as const, tags: ['a=b'] }, cameras: {}, createdAt: '' })

describe('a new replay starts with the tags in Settings', () => {
  it('createSet adds each markTag to the replay on the server, in order', async () => {
    const created: unknown[][] = []
    vi.spyOn(replaySetsApi, 'create').mockResolvedValue(made('rs-1'))
    vi.spyOn(libraryApi, 'createTag').mockImplementation(async (g, n) => (created.push([g, n]), { name: n, count: 0 }))
    const id = await actions.createSet('Match', { kind: 'tags', tags: ['a=b'] })
    expect(id).toBe('rs-1')
    await vi.waitFor(() => expect(created).toHaveLength(4))
    expect(created).toEqual([[id, 'Goal'], [id, 'Foul'], [id, 'Offside'], [id, 'Save']])
  })
  it('a failure is logged and never blocks creating the replay or the other tags', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const created: string[] = []
    vi.spyOn(replaySetsApi, 'create').mockResolvedValue(made('rs-2'))
    vi.spyOn(libraryApi, 'createTag').mockImplementation(async (_g, n) => {
      if (n === 'Foul') throw new Error('down')
      created.push(n)
      return { name: n, count: 0 }
    })
    const id = await actions.createSet('Match 2', { kind: 'tags', tags: ['a=b'] })
    expect(id).toBe('rs-2')
    await vi.waitFor(() => expect(created).toEqual(['Goal', 'Offside', 'Save']))
    expect(warn).toHaveBeenCalled()
  })
  it('a set the API refuses is not made, and nothing is seeded', async () => {
    vi.spyOn(replaySetsApi, 'create').mockRejectedValue(new Error('503'))
    const seed = vi.spyOn(libraryApi, 'createTag')
    await expect(actions.createSet('Match 3', { kind: 'tags', tags: ['a=b'] })).rejects.toThrow('503')
    expect(seed).not.toHaveBeenCalled()
  })
})
