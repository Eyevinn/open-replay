import { afterEach, describe, expect, it, vi } from 'vitest'
import { libraryApi } from '../lib/libraryApi'
import { actions } from './store'

afterEach(() => vi.restoreAllMocks())

describe('a new group starts with the tags in Settings', () => {
  it('createGroup adds each markTag to the group on the server, in order', async () => {
    const created: unknown[][] = []
    vi.spyOn(libraryApi, 'createTag').mockImplementation(async (g, n) => (created.push([g, n]), { name: n, count: 0 }))
    const id = actions.createGroup('Match', [], null)
    await vi.waitFor(() => expect(created).toHaveLength(4))
    expect(created).toEqual([[id, 'Goal'], [id, 'Foul'], [id, 'Offside'], [id, 'Save']])
  })
  it('a failure is logged and never blocks creating the group or the other tags', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const created: string[] = []
    vi.spyOn(libraryApi, 'createTag').mockImplementation(async (_g, n) => {
      if (n === 'Foul') throw new Error('down')
      created.push(n)
      return { name: n, count: 0 }
    })
    const id = actions.createGroup('Match 2', [], null)
    expect(id).toBeTruthy()
    await vi.waitFor(() => expect(created).toEqual(['Goal', 'Offside', 'Save']))
    expect(warn).toHaveBeenCalled()
  })
})
