import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { libraryApi } from '../lib/libraryApi'
import { replaySetsApi } from '../lib/replaySetsApi'
import { actions, loadSets, useData } from './store'

afterEach(() => vi.restoreAllMocks())

const doc = (over: object = {}) => ({ id: 'rs-1', name: 'Final', gateway: 'tams.test', selector: { kind: 'tags' as const, tags: ['a=b'] }, cameras: {}, createdAt: '', ...over })

describe('the replay sets in the store', () => {
  it('reads them from the API, and says when it could not', async () => {
    const hook = renderHook(() => useData())
    vi.spyOn(replaySetsApi, 'list').mockResolvedValueOnce([doc()])
    await act(() => loadSets())
    expect(hook.result.current.sets.map((s) => s.id)).toContain('rs-1')
    expect(hook.result.current.setsState).toEqual({ status: 'ok', error: '' })
    vi.spyOn(replaySetsApi, 'list').mockRejectedValueOnce(new Error('the API is down'))
    await act(() => loadSets())
    expect(hook.result.current.setsState).toMatchObject({ status: 'error', error: 'the API is down' })
    expect(hook.result.current.sets.map((s) => s.id)).toContain('rs-1') // the last good answer stays
  })

  it('edits a camera by its key, keeping the edits made before', async () => {
    vi.spyOn(replaySetsApi, 'list').mockResolvedValue([doc()])
    await act(() => loadSets())
    const patch = vi.spyOn(replaySetsApi, 'patch').mockImplementation(async (_id, p) => doc({ cameras: p.cameras }))
    await actions.editCamera('rs-1', 'video_in_0', { label: 'Wide' })
    await actions.editCamera('rs-1', 'video_in_0', { offsetMs: 40 })
    expect(patch).toHaveBeenLastCalledWith('rs-1', { cameras: { video_in_0: { label: 'Wide', offsetMs: 40 } } })
  })

  it('renames a set through the API and shows the name it answered', async () => {
    vi.spyOn(replaySetsApi, 'list').mockResolvedValue([doc()])
    await act(() => loadSets())
    const hook = renderHook(() => useData())
    vi.spyOn(replaySetsApi, 'patch').mockResolvedValue(doc({ name: 'Cup final' }))
    await act(() => actions.renameSet('rs-1', 'Cup final'))
    expect(hook.result.current.sets.find((s) => s.id === 'rs-1')!.name).toBe('Cup final')
  })

  it('deletes a set on the API first, then drops it here, and keeps it when the API refuses', async () => {
    vi.spyOn(replaySetsApi, 'list').mockResolvedValue([doc()])
    await act(() => loadSets())
    const hook = renderHook(() => useData())
    vi.spyOn(replaySetsApi, 'remove').mockRejectedValueOnce(new Error('409'))
    await expect(actions.deleteSet('rs-1')).rejects.toThrow('409')
    expect(hook.result.current.sets.map((s) => s.id)).toContain('rs-1')
    vi.spyOn(replaySetsApi, 'remove').mockResolvedValue(undefined as never)
    await act(() => actions.deleteSet('rs-1'))
    expect(hook.result.current.sets.map((s) => s.id)).not.toContain('rs-1')
  })
})

describe('a clip remembers the camera key of the camera it was cut on', () => {
  const clip = { groupId: 'g1', streamId: 'f-a', inT: '1', outT: '2', at: 0, durationMs: 1 }
  it('takes the key from the running replay\'s cameras', async () => {
    const create = vi.spyOn(libraryApi, 'createClip').mockResolvedValue({ number: 1 } as never)
    vi.spyOn(libraryApi, 'patchClip').mockResolvedValue({} as never)
    actions.setCameras('g1', [{ flowId: 'f-a', key: 'video_in_0' }, { flowId: 'f-b', key: null }])
    await actions.saveClip(clip)
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ streamId: 'f-a', cameraKey: 'video_in_0' }))
    await actions.saveClip({ ...clip, streamId: 'f-b' })
    expect(create.mock.calls.at(-1)![0]).not.toHaveProperty('cameraKey')
  })
})
