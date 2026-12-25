import { beforeEach, describe, expect, it, vi } from 'vitest'

const createClip = vi.fn()
const patchClip = vi.fn()
const createPlaylist = vi.fn()
const patchPlaylist = vi.fn()
let n = 0
vi.mock('../lib/libraryApi', () => ({
  libraryId: (kind: string) => `${kind}:${++n}`,
  libraryApi: {
    createClip: (c: unknown) => createClip(c),
    patchClip: (id: string, p: unknown) => patchClip(id, p),
    createPlaylist: (p: unknown) => createPlaylist(p),
    patchPlaylist: (id: string, p: unknown) => patchPlaylist(id, p),
    load: vi.fn().mockResolvedValue({ marks: [], clips: [], playlists: [] }),
  },
}))

import { act, renderHook } from '@testing-library/react'
import { actions, useData } from './store'

const state = renderHook(() => useData())
const now = () => state.result.current

describe('the camera of a clip and of a playlist entry (#57)', () => {
  beforeEach(() => {
    for (const f of [createClip, patchClip, createPlaylist, patchPlaylist]) f.mockReset().mockResolvedValue({ number: 1 })
  })

  it('setClipCamera shows at once and patches the stream id and the camera key', async () => {
    actions.setCameras('g1', [{ flowId: 'cam-1', key: 'k1' }, { flowId: 'cam-2', key: 'k2' }])
    const clip = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    patchClip.mockClear()
    act(() => actions.setClipCamera(clip.id, 'cam-2'))
    expect(now().clips.find((c) => c.id === clip.id)).toMatchObject({ streamId: 'cam-2', cameraKey: 'k2' })
    await actions.settled()
    expect(patchClip).toHaveBeenCalledWith(clip.id, { streamId: 'cam-2', cameraKey: 'k2' })
    actions.setClipCamera(clip.id, 'cam-2') // already its camera: nothing is sent
    await actions.settled()
    expect(patchClip).toHaveBeenCalledTimes(1)
  })

  it('setItemCamera changes one entry only and sends the playlist', async () => {
    const clip = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    const pid = actions.createPlaylist('P', 'g1')
    await actions.addItem(pid, clip.id)
    await actions.addItem(pid, clip.id)
    patchPlaylist.mockClear()
    act(() => actions.setItemCamera(pid, 1, 'cam-2'))
    const items = now().playlists.find((p) => p.id === pid)!.items
    expect(items.map((i) => i.streamId)).toEqual([undefined, 'cam-2'])
    expect(now().clips.find((c) => c.id === clip.id)!.streamId).toBe('cam-1') // the clip itself is unchanged
    await actions.settled()
    expect(patchPlaylist).toHaveBeenCalledTimes(1)
    expect(patchPlaylist.mock.calls[0]![1].items[1].streamId).toBe('cam-2')
  })

  it('addClipAngle makes a clip of its own with the same range and tags, shows it at once and answers with the server\'s number', async () => {
    const src = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '10', outT: '20', at: 5, durationMs: 0, tags: ['Goal'] })
    createClip.mockResolvedValue({ number: 8, createdAt: '2026-12-01T10:00:00.000Z' })
    let made: ReturnType<typeof actions.addClipAngle> = null
    act(() => void (made = actions.addClipAngle(src.id, 'cam-2')))
    expect(made!.clip).toMatchObject({ groupId: 'g1', streamId: 'cam-2', inT: '10', outT: '20', tags: ['Goal'], number: 0 })
    expect(made!.clip.id).not.toBe(src.id)
    expect(now().clips.some((c) => c.id === made!.clip.id)).toBe(true)
    expect(made!.clip.createdAt).toBeTruthy()
    const saved = await made!.saved
    expect(saved).toMatchObject({ number: 8, name: 'Clip 8', createdAt: '2026-12-01T10:00:00.000Z' })
    expect(createClip).toHaveBeenLastCalledWith(expect.objectContaining({ streamId: 'cam-2', tags: ['Goal'], id: made!.clip.id }))
    expect(actions.addClipAngle('clip:nope', 'cam-2')).toBeNull()
  })

  it('an imported clip never gets a camera: not on the clip, not on its entry, and no other angle', async () => {
    const id = actions.addClip({ groupId: 'g1', name: 'Sting', streamId: 'file-1', inT: '1', outT: '2', at: 0, durationMs: 0, tags: [], imported: true })
    const pid = actions.createPlaylist('P', 'g1')
    await actions.addItem(pid, id)
    await actions.settled()
    patchClip.mockClear()
    patchPlaylist.mockClear()
    createClip.mockClear()
    act(() => actions.setClipCamera(id, 'cam-2'))
    act(() => actions.setItemCamera(pid, 0, 'cam-2'))
    expect(actions.addClipAngle(id, 'cam-2')).toBeNull()
    await actions.settled()
    expect(now().clips.find((c) => c.id === id)!.streamId).toBe('file-1')
    expect(now().playlists.find((p) => p.id === pid)!.items[0]!.streamId).toBeUndefined()
    expect(patchClip).not.toHaveBeenCalled()
    expect(patchPlaylist).not.toHaveBeenCalled()
    expect(createClip).not.toHaveBeenCalled()
  })

  it('addItemAfter puts the entry right below silent when the entry is, and no speed, and moves nothing else', async () => {
    const a = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    const b = await actions.saveClip({ groupId: 'g1', streamId: 'cam-2', inT: '3', outT: '4', at: 0, durationMs: 0 })
    const c = await actions.saveClip({ groupId: 'g1', streamId: 'cam-3', inT: '5', outT: '6', at: 0, durationMs: 0 })
    const pid = actions.createPlaylist('Q', 'g1')
    await actions.addItem(pid, a.id)
    await actions.addItem(pid, b.id)
    act(() => void actions.setItemSpeed(pid, 0, 0.5))
    act(() => void actions.toggleItemChannel(pid, 0, 0, [0]))
    act(() => void actions.addItemAfter(pid, 0, c.id))
    const items = now().playlists.find((p) => p.id === pid)!.items
    expect(items.map((i) => i.clipId)).toEqual([a.id, c.id, b.id])
    expect(items[1]).toMatchObject({ audioChannels: [] })
    expect(items[1]).not.toHaveProperty('speed') // follows its clip (ADR-0015)
    await actions.addItemAfter(pid, 9, c.id) // no such entry: nothing changes
    expect(now().playlists.find((p) => p.id === pid)!.items).toHaveLength(3)
  })

  it('toggleClipChannel shows the change at once, patches the clip\'s list and reads an old clip with no list as all channels', async () => {
    const a = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    const b = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    const listOf = (id: string) => now().clips.find((c) => c.id === id)!.audioChannels
    patchClip.mockClear()
    act(() => actions.toggleClipChannel(a.id, 1, [0, 1, 2])) // no list: all channels, so this turns 1 off
    expect(listOf(a.id)).toEqual([0, 2])
    await actions.settled()
    expect(patchClip).toHaveBeenLastCalledWith(a.id, { audioChannels: [0, 2] })
    act(() => actions.toggleClipChannel(a.id, 1, [0, 1, 2]))
    expect(listOf(a.id)).toEqual([0, 1, 2])
    for (const ch of [0, 1, 2]) act(() => actions.toggleClipChannel(b.id, ch, [0, 1, 2]))
    expect(listOf(b.id)).toEqual([]) // every channel off is an empty list: silent
    await actions.settled()
    expect(patchClip).toHaveBeenLastCalledWith(b.id, { audioChannels: [] })
  })

  it('addItem starts the entry from a copy of its clip\'s channels, which the entry then keeps as its own (#201)', async () => {
    const a = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    const q = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    for (const ch of [0, 1, 2]) act(() => actions.toggleClipChannel(q.id, ch, [0, 1, 2]))
    const plain = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    act(() => actions.toggleClipChannel(a.id, 0, [0, 1, 2])) // the clip plays [1, 2]
    const pid = actions.createPlaylist('Copy', 'g1')
    await actions.addItem(pid, a.id)
    await actions.addItem(pid, q.id)
    await actions.addItem(pid, plain.id)
    const items = () => now().playlists.find((p) => p.id === pid)!.items
    expect(items().map((i) => i.audioChannels)).toEqual([[1, 2], [], undefined]) // a silent clip gives none; a clip with no list leaves it to the server
    act(() => actions.toggleItemChannel(pid, 0, 1, [0, 1, 2]))
    expect(items()[0]!.audioChannels).toEqual([2])
    expect(now().clips.find((c) => c.id === a.id)!.audioChannels).toEqual([1, 2]) // the clip is unchanged
    act(() => actions.toggleClipChannel(a.id, 2, [0, 1, 2]))
    expect(items()[0]!.audioChannels).toEqual([2]) // and a later change of the clip leaves the entry
  })

  it('takes the entryId the server gives a new entry and sends it back on the next save (#95)', async () => {
    const a = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    const pid = actions.createPlaylist('R', 'g1')
    patchPlaylist.mockImplementation(async (_id: string, p: { items?: unknown[] }) => ({ items: (p.items ?? []).map((it, i) => ({ ...(it as object), entryId: `srv-${i}` })) }))
    await actions.addItem(pid, a.id)
    expect(now().playlists.find((p) => p.id === pid)!.items[0]!.entryId).toBe('srv-0')
    patchPlaylist.mockClear()
    await actions.addItem(pid, a.id)
    expect(patchPlaylist.mock.calls[0]![1].items.map((i: { entryId?: string }) => i.entryId)).toEqual(['srv-0', undefined])
  })
})

describe('video transition overrides (#330)', () => {
  it('a duplicated entry keeps them, and the save sends both', async () => {
    for (const f of [createClip, patchClip, createPlaylist, patchPlaylist]) f.mockReset().mockResolvedValue({ number: 1 })
    const clip = await actions.saveClip({ groupId: 'g1', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0 })
    const pid = actions.createPlaylist('V', 'g1')
    const videoTransition = { type: 'wipe', wipeDirection: 'rightToLeft' } as const
    await actions.restoreItem(pid, 0, { clipId: clip.id, entryId: 'e1', videoTransition })
    await actions.duplicateItem(pid, 0)
    await actions.settled()
    expect(now().playlists.find((p) => p.id === pid)!.items.map((i) => i.videoTransition)).toEqual([videoTransition, videoTransition])
    expect(patchPlaylist.mock.calls.at(-1)![1].items.map((i: { videoTransition: unknown }) => i.videoTransition)).toEqual([videoTransition, videoTransition])
  })
})
