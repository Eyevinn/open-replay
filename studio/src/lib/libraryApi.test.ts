import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip, Mark, Playlist } from '../model'
import { libraryApi, libraryId } from './libraryApi'
import { sortClips } from '../replayPage/clipsTabLogic'

/** A fetch that answers from a table of paths, and remembers what it was sent. */
function stubFetch(answers: Record<string, unknown>) {
  const sent: { url: string; method: string; body: unknown }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const path = new URL(url).pathname.replace('/api/v1', '') + new URL(url).search
      sent.push({ url: path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined })
      const hit = Object.entries(answers).find(([p]) => path.startsWith(p))
      return new Response(JSON.stringify(hit ? hit[1] : {}), { status: hit ? 200 : 404 })
    }),
  )
  return sent
}

beforeEach(() => vi.unstubAllGlobals())
afterEach(() => vi.unstubAllGlobals())

describe('the library on the API', () => {
  it('reads marks, clips and playlists into the studio\'s shapes, with times left on the group axis', async () => {
    stubFetch({
      '/marks': [{ id: 'mark:1', groupId: 'g1', t: '1800000000123456789', utcMs: 1799999963123 }],
      '/clips': [{ id: 'clip:1', groupId: 'g1', number: 7, name: 'Clip 7', streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000008000000000', utcMs: 1799999963000, tags: ['Goal', 'Offside'] }],
      '/playlists': [{ id: 'playlist:1', name: 'Highlights', items: [{ clipId: 'clip:1', speed: 0.5 }], autoPlay: true, endAction: 'loop' }],
    })
    const lib = await libraryApi.load()
    expect(lib.marks[0]).toEqual({ id: 'mark:1', groupId: 'g1', t: '1800000000123456789', at: 1799999963123 })
    expect(lib.clips[0]).toMatchObject({ inT: '1800000000000000000', outT: '1800000008000000000', durationMs: 8000, number: 7, tags: ['Goal', 'Offside'] })
    expect(lib.clips[0]!.speed).toBe(1) // the API's own default, 100 %
    expect(lib.clips[0]).not.toHaveProperty('starred')
    expect(lib.clips[0]).not.toHaveProperty('tag')
    expect(lib.playlists[0]).toEqual({ id: 'playlist:1', name: 'Highlights', items: [{ clipId: 'clip:1', speed: 0.5 }], autoPlay: true, endAction: 'loop' })
  })

  it('reads when the server stored a clip (createdAt), which orders clips with the same In, and never sends it back', async () => {
    const sent = stubFetch({ '/marks': [], '/playlists': [], '/clips': [{ id: 'clip:1', groupId: 'g1', number: 1, name: 'Clip 1', streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000008000000000', createdAt: '2026-12-01T10:00:00.000Z' }] })
    const lib = await libraryApi.load()
    expect(lib.clips[0]?.createdAt).toBe('2026-12-01T10:00:00.000Z')
    await libraryApi.createClip(lib.clips[0]!)
    expect(JSON.stringify(sent.find((c) => c.method === 'POST')!.body)).not.toContain('createdAt')
  })
  it('sorts a stored import that has only `imported` and `createdAt` by when it was imported (#306)', async () => {
    const doc = (number: number, inT: string, extra: object) => ({ id: `clip:${number}`, groupId: 'g1', number, name: `Clip ${number}`, streamId: 'cam-1', inT, outT: (BigInt(inT) + 8_000_000_000n).toString(), ...extra })
    // 2026-12-01T10:00:00Z on the TAI axis; the import's In is a day before it
    const at = BigInt(Date.parse('2026-12-01T10:00:00.000Z') + 37_000) * 1_000_000n
    stubFetch({
      '/marks': [],
      '/playlists': [],
      '/clips': [
        doc(1, (at - 3_600_000_000_000n).toString(), { createdAt: '2026-12-01T09:00:10.000Z' }),
        doc(2, (at - 86_400_000_000_000n).toString(), { createdAt: '2026-12-01T10:00:00.000Z', imported: true }),
      ],
    })
    expect(sortClips((await libraryApi.load()).clips).map((c) => c.number)).toEqual([2, 1])
  })
  it('shows a wall-clock time for an item the API holds none for, 37 s behind the axis', async () => {
    stubFetch({ '/marks': [{ id: 'mark:2', groupId: 'g1', t: '1800000000000000000' }], '/clips': [], '/playlists': [] })
    const lib = await libraryApi.load()
    expect(lib.marks[0]?.at).toBe(1_800_000_000_000 - 37_000)
  })

  it('defaults a playlist\'s autoPlay to false', async () => {
    stubFetch({ '/marks': [], '/clips': [], '/playlists': [{ id: 'playlist:4', name: 'P', items: [] }] })
    expect((await libraryApi.load()).playlists[0]?.autoPlay).toBe(false)
  })
  it('sends autoPlay when a playlist has it', async () => {
    const sent = stubFetch({ '/playlists': {} })
    await libraryApi.createPlaylist({ id: 'playlist:5', name: 'P', groupId: 'g1', items: [], autoPlay: true })
    expect(sent[0]?.body).toMatchObject({ autoPlay: true })
  })
  it('reads a playlist\'s group', async () => {
    stubFetch({ '/marks': [], '/clips': [], '/playlists': [{ id: 'playlist:6', name: 'P', groupId: 'g7', items: [] }] })
    expect((await libraryApi.load()).playlists[0]?.groupId).toBe('g7')
  })
  it('contract: a playlist create body has what the API requires (id, name, groupId), and items and autoPlay only as the API takes them', async () => {
    const sent = stubFetch({ '/playlists': {} })
    await libraryApi.createPlaylist({ id: 'playlist:8', name: 'P', groupId: 'g1', items: [] })
    const body = sent[0]?.body as Record<string, unknown>
    for (const k of ['id', 'name', 'groupId', 'items']) expect(body).toHaveProperty(k)
    expect(body.groupId).toBe('g1')
    expect(body.id).toMatch(/^playlist:/)
  })
  it('defaults a playlist\'s end action to freeze', async () => {
    stubFetch({ '/marks': [], '/clips': [], '/playlists': [{ id: 'playlist:3', name: 'P', items: [] }] })
    expect((await libraryApi.load()).playlists[0]?.endAction).toBe('freeze')
  })

  it('sends a new clip with its own id and its group-axis range unchanged', async () => {
    const sent = stubFetch({ '/clips': {} })
    const clip: Clip = { id: libraryId('clip'), groupId: 'g1', number: 0, name: 'Goal', streamId: 'cam-1', inT: '1800000000000000000', outT: '1800000008000000000', at: 1_799_999_963_000, durationMs: 8000, tags: ['Goal'] }
    await libraryApi.createClip(clip)
    expect(clip.id).toMatch(/^clip:[0-9a-f-]{36}$/)
    expect(sent[0]).toMatchObject({ url: '/clips', method: 'POST' })
    expect(sent[0]?.body).toMatchObject({ id: clip.id, groupId: 'g1', streamId: 'cam-1', inT: clip.inT, outT: clip.outT, tags: ['Goal'], utcMs: clip.at })
    // The server gives the number, and the clip has no speed, star or single tag.
    for (const k of ['number', 'speed', 'starred', 'tag']) expect(sent[0]?.body).not.toHaveProperty(k)
  })

  it('sends a mark with its exact time and a playlist with its entries and end action', async () => {
    const sent = stubFetch({ '/marks': {}, '/playlists': {} })
    const mark: Mark = { id: 'mark:9', groupId: 'g1', t: '123', at: 5 }
    const playlist: Playlist = { id: 'playlist:9', name: 'P', groupId: 'g1', items: [{ clipId: 'clip:1', speed: 1, audio: true }], endAction: 'live' }
    await libraryApi.createMark(mark)
    await libraryApi.createPlaylist(playlist)
    expect(sent[0]?.body).toEqual({ id: 'mark:9', groupId: 'g1', t: '123', utcMs: 5 })
    expect(sent[1]?.body).toMatchObject({ id: 'playlist:9', groupId: 'g1', items: [{ clipId: 'clip:1', speed: 1, audio: true }], endAction: 'live' })
  })

  it('carries a mark name both ways, and renames with PATCH (empty clears)', async () => {
    const sent = stubFetch({ '/marks': [{ id: 'mark:1', groupId: 'g1', t: '5', utcMs: 1, name: 'Goal' }, { id: 'mark:2', groupId: 'g1', t: '6', utcMs: 2 }], '/clips': [], '/playlists': [] })
    const { marks } = await libraryApi.load()
    expect(marks[0]).toEqual({ id: 'mark:1', groupId: 'g1', t: '5', at: 1, name: 'Goal' })
    expect(marks[1]).not.toHaveProperty('name')
    await libraryApi.createMark({ id: 'mark:3', groupId: 'g1', t: '7', at: 3, name: 'X' })
    await libraryApi.renameMark('mark:3', '')
    const patch = sent.at(-1)!
    expect(patch.method).toBe('PATCH')
    expect(patch.url).toContain('/marks/mark%3A3')
    expect(patch.body).toEqual({ name: '' })
  })

  it('keeps entryId and enabled, leaves speed out when the API sent none, and sends them back on a save (#95)', async () => {
    const sent = stubFetch({
      '/marks': [], '/clips': [],
      '/playlists': [{ id: 'playlist:3', name: 'P', groupId: 'g1', items: [{ entryId: 'e-1', enabled: false, clipId: 'clip:1', speed: 0.5 }, { entryId: 'e-2', enabled: true, clipId: 'clip:2' }] }],
      '/playlists/playlist%3A3': {},
    })
    const [p] = (await libraryApi.load()).playlists
    expect(p!.items[0]).toMatchObject({ entryId: 'e-1', enabled: false, speed: 0.5 })
    expect(p!.items[1]).toMatchObject({ entryId: 'e-2', enabled: true })
    expect('speed' in p!.items[1]!).toBe(false)
    await libraryApi.patchPlaylist('playlist:3', { items: p!.items })
    const body = sent.at(-1)!.body as { items: { entryId: string; enabled: boolean; speed?: number }[] }
    expect(body.items.map((i) => [i.entryId, i.enabled, i.speed])).toEqual([['e-1', false, 0.5], ['e-2', true, undefined]])
  })

  it('reads entries with their camera and audio switch, and fills what an older entry lacks', async () => {
    stubFetch({
      '/marks': [],
      '/clips': [],
      '/playlists': [{ id: 'playlist:2', name: 'P', groupId: 'g1', items: [{ clipId: 'clip:1', streamId: 'cam-2', speed: 1, audio: false }, { clipId: 'clip:2' }, { clipId: 'clip:3', audioChannels: [0, 2] }] }],
    })
    const [p] = (await libraryApi.load()).playlists
    expect(p!.items).toEqual([
      { clipId: 'clip:1', streamId: 'cam-2', speed: 1, audio: false },
      { clipId: 'clip:2' }, // no `audio: true` is made up (ADR-0022)
      { clipId: 'clip:3', audioChannels: [0, 2] },
    ])
  })

  it('patches Auto-play, and Save as posts the new name to the copy route and reads the copy', async () => {
    const sent = stubFetch({ '/playlists/playlist%3A1/copy': { id: 'playlist:7', name: 'P (copy)', groupId: 'g1', autoPlay: true, items: [{ clipId: 'clip:1', streamId: 'cam-2', speed: 1, audio: false }] }, '/playlists/playlist%3A1': {} })
    await libraryApi.patchPlaylist('playlist:1', { autoPlay: false })
    expect(sent[0]).toMatchObject({ url: '/playlists/playlist%3A1', method: 'PATCH', body: { autoPlay: false } })
    const copy = await libraryApi.copyPlaylist('playlist:1', 'P (copy)')
    expect(sent[1]).toMatchObject({ url: '/playlists/playlist%3A1/copy', method: 'POST', body: { name: 'P (copy)' } })
    expect(copy).toMatchObject({ id: 'playlist:7', name: 'P (copy)', groupId: 'g1', autoPlay: true })
    expect(copy.items[0]).toEqual({ clipId: 'clip:1', streamId: 'cam-2', speed: 1, audio: false })
  })

  it('reads a clip\'s audio switch (on when the server has none) and sends it when a clip is created or patched', async () => {
    const sent = stubFetch({ '/marks': [], '/playlists': [], '/clips': [{ id: 'clip:1', groupId: 'g1', number: 1, name: 'A', streamId: 'cam-1', inT: '1', outT: '2', audio: false }, { id: 'clip:2', groupId: 'g1', number: 2, name: 'B', streamId: 'cam-1', inT: '1', outT: '2' }] })
    const { clips } = await libraryApi.load()
    expect(clips.map((c) => c.audio)).toEqual([false, true])
    sent.length = 0
    await libraryApi.createClip(clips[0]!)
    expect(sent[0]?.body).toMatchObject({ audio: false })
    await libraryApi.patchClip('clip:1', { audio: true })
    expect(sent[1]).toMatchObject({ method: 'PATCH', body: { audio: true } })
  })

  it('reads a clip with no tags as an empty list, and sends only the fields the API takes when a clip is patched', async () => {
    const sent = stubFetch({ '/clips': [{ id: 'clip:2', groupId: 'g1', number: 1, name: 'Clip 1', streamId: 'cam-1', inT: '1', outT: '2' }], '/marks': [], '/playlists': [] })
    expect((await libraryApi.load()).clips[0]?.tags).toEqual([])
    await libraryApi.patchClip('clip:2', { tags: ['Goal'] })
    expect(sent.at(-1)).toMatchObject({ url: '/clips/clip%3A2', method: 'PATCH', body: { tags: ['Goal'] } })
  })

  it('hands back the clip number the server gave a new clip', async () => {
    stubFetch({ '/clips': { id: 'clip:3', groupId: 'g1', number: 12, name: 'Clip 12', streamId: 'cam-1', inT: '1', outT: '2', tags: [] } })
    const doc = await libraryApi.createClip({ id: 'clip:3', groupId: 'g1', number: 0, name: 'Clip 12', streamId: 'cam-1', inT: '1', outT: '2', at: 0, durationMs: 0, tags: [] })
    expect(doc.number).toBe(12)
  })

  it('turns an error reply into a thrown message, preferring the detail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Bad Request', message: 'body/t TAI nanoseconds as a decimal string' }), { status: 400 })))
    await expect(libraryApi.createMark({ id: 'mark:x', groupId: 'g', t: 'abc', at: 1 })).rejects.toThrow('body/t TAI nanoseconds as a decimal string')
  })
})

describe('audio transitions (#309)', () => {
  it('keeps the playlist\'s and an entry\'s audio transition on load', async () => {
    stubFetch({
      '/marks': [],
      '/clips': [],
      '/playlists': [{ id: 'playlist:1', name: 'A', groupId: 'g1', items: [{ clipId: 'clip:1', audioTransition: { offsetMs: -100 } }], audioTransition: { type: 'vFade', fadeInMs: 300 } }],
    })
    const p = (await libraryApi.load()).playlists[0]!
    expect(p.audioTransition).toEqual({ type: 'vFade', fadeInMs: 300 })
    expect(p.items[0]!.audioTransition).toEqual({ offsetMs: -100 })
  })
})

describe('video transitions (#330)', () => {
  it('keeps the playlist\'s and an entry\'s video transition on load, and sends the entry\'s back with a save', async () => {
    const own = { type: 'wipe', wipeDirection: 'rightToLeft', fadeColour: '#ffffff' } as const
    const sent = stubFetch({
      '/marks': [],
      '/clips': [],
      '/playlists': [{ id: 'playlist:1', name: 'A', groupId: 'g1', items: [{ clipId: 'clip:1', videoTransition: own }], videoTransition: { type: 'vFade', fadeInMs: 300 } }],
    })
    const p = (await libraryApi.load()).playlists[0]!
    expect(p.videoTransition).toEqual({ type: 'vFade', fadeInMs: 300 })
    expect(p.items[0]!.videoTransition).toEqual(own)
    await libraryApi.patchPlaylist(p.id, { items: p.items }).catch(() => undefined)
    expect(sent.at(-1)).toMatchObject({ method: 'PATCH', body: { items: [{ videoTransition: own }] } })
  })
})

describe('video transitions (#331)', () => {
  it('reads and changes the system defaults, and patches a playlist with only the named settings', async () => {
    const sent = stubFetch({ '/settings/video-transition': { type: 'cut' }, '/playlists/p1': {} })
    await libraryApi.videoTransitionDefaults()
    await libraryApi.patchVideoTransitionDefaults({ type: 'mix' })
    await libraryApi.patchPlaylist('p1', { videoTransition: { durationMs: 600 } })
    expect(sent).toEqual([
      { url: '/settings/video-transition', method: 'GET', body: undefined },
      { url: '/settings/video-transition', method: 'PATCH', body: { type: 'mix' } },
      { url: '/playlists/p1', method: 'PATCH', body: { videoTransition: { durationMs: 600 } } },
    ])
  })
})
