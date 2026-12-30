import { afterEach, describe, expect, it, vi } from 'vitest'
import { setChosenLiveMargin } from './liveMargin'
import { problemLines, replaySetsApi, startReplay, StartRefused, type SetReport } from './replaySetsApi'

/** A fetch that answers from a table of `METHOD path` and remembers what it was asked. */
function fakeFetch(table: Record<string, { status?: number; body: unknown }>) {
  const calls: { method: string; path: string; json?: unknown }[] = []
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const path = String(url).replace(/^.*\/api\/v1/, '')
    const method = init?.method ?? 'GET'
    calls.push({ method, path, json: init?.body ? JSON.parse(init.body) : undefined })
    const hit = table[`${method} ${path}`]
    if (!hit) return new Response(JSON.stringify({ error: `no answer for ${method} ${path}` }), { status: 404 })
    return new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 })
  })
  return calls
}

afterEach(() => vi.unstubAllGlobals())

const failing: SetReport = {
  ok: false,
  problems: [],
  cameras: [
    { key: 'video_in_0', label: 'Cam A', flowId: 'f-a', ok: true },
    { key: 'video_in_1', label: 'Cam B', flowId: 'f-b', ok: false, reason: 'no_footage', message: 'The source has no recording yet.' },
  ],
}

describe('startReplay', () => {
  it('starts the set with the SRT address, then reads the status of its group', async () => {
    const calls = fakeFetch({
      'PUT /replay-sets/rs-1/playback': { body: { flowId: 'f1', cameras: [] } },
      'GET /groups/rs-1/playback': { body: { running: false } },
    })
    expect(await startReplay('rs-1', 'srt://127.0.0.1:5030?mode=caller')).toEqual({ running: false })
    expect(calls[0]).toEqual({ method: 'PUT', path: '/replay-sets/rs-1/playback', json: { srtUri: 'srt://127.0.0.1:5030?mode=caller' } })
  })

  it('sends the live margin chosen in Settings, and none when nothing is chosen', async () => {
    const calls = fakeFetch({
      'PUT /replay-sets/rs-1/playback': { body: { flowId: 'f1', cameras: [] } },
      'GET /groups/rs-1/playback': { body: { running: false } },
    })
    try {
      setChosenLiveMargin(1500)
      await startReplay('rs-1')
      expect(calls[0]!.json).toEqual({ liveMarginMs: 1500 })
      setChosenLiveMargin(undefined)
      await startReplay('rs-1', 'srt://h:1')
      expect(calls.filter((c) => c.method === 'PUT')[1]!.json).toEqual({ srtUri: 'srt://h:1' })
    } finally {
      setChosenLiveMargin(undefined)
    }
  })

  it('throws a StartRefused with the report when a camera failed the check, and asks nothing else', async () => {
    const calls = fakeFetch({ 'PUT /replay-sets/rs-1/playback': { status: 409, body: { error: 'The replay was not started: a camera failed the check.', report: failing } } })
    const err = await startReplay('rs-1', 'srt://h:1').catch((e) => e)
    expect(err).toBeInstanceOf(StartRefused)
    expect((err as StartRefused).report).toEqual(failing)
    expect(calls).toHaveLength(1)
  })

  it('passes any other error on as it is', async () => {
    fakeFetch({ 'PUT /replay-sets/rs-1/playback': { status: 502, body: { error: 'Strom could not be reached' } } })
    const err = await startReplay('rs-1', 'srt://h:1').catch((e) => e)
    expect(err).not.toBeInstanceOf(StartRefused)
    expect((err as Error).message).toBe('Strom could not be reached')
  })
})

describe('problemLines', () => {
  it('names each failed camera with its reason, after the problems of the set', () => {
    expect(problemLines({ ...failing, problems: ['No recording of this production was found in the store.'] })).toEqual([
      'No recording of this production was found in the store.',
      'Cam B: The source has no recording yet.',
    ])
  })
})

describe('the replay set calls', () => {
  it('keeps the saved output of a set, and leaves it out when there is none', async () => {
    const doc = { id: 'rs-1', name: 'Final', gateway: 'tams.test', selector: { kind: 'tags', tags: ['a=b'] }, cameras: {}, createdAt: '' }
    fakeFetch({ 'GET /replay-sets': { body: [{ ...doc, outputUri: 'srt://host:1' }, { ...doc, id: 'rs-2' }] } })
    const [a, b] = await replaySetsApi.list()
    expect(a!.outputUri).toBe('srt://host:1')
    expect('outputUri' in b!).toBe(false)
  })

  it('lists, creates and patches sets', async () => {
    const doc = { id: 'rs-1', rev: '1-x', name: 'Final', gateway: 'tams.test', selector: { kind: 'tags', tags: ['production=p1'] }, cameras: {}, createdAt: '2026-11-30T00:00:00Z' }
    const calls = fakeFetch({
      'GET /replay-sets': { body: [doc] },
      'POST /replay-sets': { body: doc },
      'PATCH /replay-sets/rs-1': { body: { ...doc, name: 'Cup final' } },
      'POST /replay-sets/resolve': { body: failing },
      'POST /replay-sets/rs-1/resolve': { body: failing },
    })
    expect((await replaySetsApi.list())[0]).toMatchObject({ id: 'rs-1', selector: { kind: 'tags' } })
    await replaySetsApi.create('Final', { kind: 'tags', tags: ['production=p1'] })
    expect((await replaySetsApi.patch('rs-1', { name: 'Cup final' })).name).toBe('Cup final')
    expect((await replaySetsApi.tryOut({ kind: 'tags', tags: ['a=b'] })).ok).toBe(false)
    expect((await replaySetsApi.check('rs-1')).cameras).toHaveLength(2)
    expect(calls.find((c) => c.method === 'POST' && c.path === '/replay-sets')!.json).toEqual({ name: 'Final', selector: { kind: 'tags', tags: ['production=p1'] } })
    expect(calls.find((c) => c.path === '/replay-sets/resolve')!.json).toEqual({ selector: { kind: 'tags', tags: ['a=b'] } })
  })
})

describe('create and patch with an output and a selector', () => {
  const doc = { id: 'rs-1', name: 'A', gateway: 'g', selector: { kind: 'endpoints', flowIds: ['f1'] }, cameras: {}, createdAt: '2026-01-01T00:00:00Z' }

  it('sends outputUri on create only when there is one', async () => {
    const calls = fakeFetch({ 'POST /replay-sets': { body: { ...doc, outputUri: 'srt://x:1' } } })
    const made = await replaySetsApi.create('A', { kind: 'endpoints', flowIds: ['f1'] }, true, 'default', 'srt://x:1')
    await replaySetsApi.create('A', { kind: 'endpoints', flowIds: ['f1'] })
    expect(calls[0]!.json).toEqual({ name: 'A', selector: { kind: 'endpoints', flowIds: ['f1'] }, outputUri: 'srt://x:1' })
    expect(calls[1]!.json).toEqual({ name: 'A', selector: { kind: 'endpoints', flowIds: ['f1'] } })
    expect(made.outputUri).toBe('srt://x:1')
  })

  it('patches a selector, and removes the output with null', async () => {
    const calls = fakeFetch({ 'PATCH /replay-sets/rs-1': { body: doc } })
    await replaySetsApi.patch('rs-1', { selector: { kind: 'endpoints', flowIds: ['f2'] }, outputUri: null })
    expect(calls[0]!.json).toEqual({ selector: { kind: 'endpoints', flowIds: ['f2'] }, outputUri: null })
  })
})

describe('the graphics of a set', () => {
  const doc = { id: 'rs-1', name: 'A', gateway: 'g', selector: { kind: 'endpoints', flowIds: ['f1'] }, cameras: {}, createdAt: '2026-01-01T00:00:00Z' }

  it('keeps the choice of each layer when a set is read, and leaves out a layer that is null', async () => {
    fakeFetch({ 'GET /replay-sets': { body: [{ ...doc, dsk1: 'gfx-1', dsk2: 'gfx-2' }, { ...doc, id: 'rs-2', dsk1: null, dsk2: 'gfx-2' }, { ...doc, id: 'rs-3', dsk1: null, dsk2: null }] } })
    const [both, one, none] = await replaySetsApi.list()
    expect(both).toMatchObject({ dsk1: 'gfx-1', dsk2: 'gfx-2' })
    expect(one!.dsk2).toBe('gfx-2')
    expect('dsk1' in one!).toBe(false)
    expect('dsk1' in none!).toBe(false)
    expect('dsk2' in none!).toBe(false)
  })

  it('sends the chosen graphics on create', async () => {
    const calls = fakeFetch({ 'POST /replay-sets': { body: { ...doc, dsk1: 'gfx-1', dsk2: 'gfx-2' } } })
    const made = await replaySetsApi.create('A', { kind: 'endpoints', flowIds: ['f1'] }, true, 'default', undefined, { dsk1: 'gfx-1', dsk2: 'gfx-2' })
    expect(calls[0]!.json).toEqual({ name: 'A', selector: { kind: 'endpoints', flowIds: ['f1'] }, dsk1: 'gfx-1', dsk2: 'gfx-2' })
    expect(made).toMatchObject({ dsk1: 'gfx-1', dsk2: 'gfx-2' })
  })
})
