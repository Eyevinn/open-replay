import { beforeEach, describe, expect, it, vi } from 'vitest'

const createClip = vi.fn()
const patchClip = vi.fn()
vi.mock('../lib/libraryApi', () => ({
  libraryId: () => `clip:${Math.random().toString(16).slice(2)}`,
  libraryApi: { createClip: (c: unknown) => createClip(c), patchClip: (id: string, p: unknown) => patchClip(id, p), list: vi.fn().mockResolvedValue({ marks: [], clips: [], playlists: [] }) },
}))

import { actions } from './store'

const input = { groupId: 'g1', streamId: 'cam-1', inT: '1000000000', outT: '3000000000', at: 0, durationMs: 2000 }

describe('actions.saveClip', () => {
  beforeEach(() => {
    createClip.mockReset()
    patchClip.mockReset()
  })
  it('names the clip from the server number and answers with it', async () => {
    createClip.mockResolvedValue({ number: 7 })
    patchClip.mockResolvedValue({})
    const clip = await actions.saveClip(input)
    expect(clip).toMatchObject({ number: 7, name: 'Clip 7', tags: [], groupId: 'g1', streamId: 'cam-1' })
    expect(createClip).toHaveBeenCalledWith(expect.objectContaining({ inT: input.inT, outT: input.outT, tags: [] }))
    expect(patchClip).toHaveBeenCalledWith(clip.id, { name: 'Clip 7' })
  })
  it('rejects when the server refuses', async () => {
    createClip.mockRejectedValue(new Error('no'))
    await expect(actions.saveClip(input)).rejects.toThrow('no')
  })
})
