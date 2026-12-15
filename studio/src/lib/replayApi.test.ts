import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_URL } from './api'
import { cutToProgram, prvGroupOf, replayStatus, STOP_TIMEOUT_MS, stopReplay, withoutSharedProduction } from './replayApi'
import { programLabel } from './useProgramAngle'

const playback = {
  running: true,
  flowId: 'f1',
  state: 'playing',
  group: 'studio-g1',
  stromPath: '/api/v1/strom',
  programPath: '/api/v1/strom/whep/pgm',
  strip: { path: '/api/v1/strom/whep/strip', width: 960, height: 270, tiles: [{ index: 0, x: 0, y: 0, width: 480, height: 270 }, { index: 1, x: 480, y: 0, width: 480, height: 270 }] },
  sources: [
    { index: 0, label: 'Camera 1' },
    { index: 1, label: 'Camera 2' },
  ],
  clipPlayers: [{ player: 'a', index: 2, label: 'Clip' }],
  mixer: { program: 1 },
  liveMarginMs: 1000,
  srtUri: null,
  outdated: false,
}
const prvPlayback = { ...playback, flowId: 'f2', group: 'studio-g1-prv', programPath: '/api/v1/strom/whep/prv', strip: { path: '/api/v1/strom/whep/pstrip', width: 960, height: 270, tiles: [{ index: 0, x: 0, y: 0, width: 480, height: 270 }, { index: 1, x: 480, y: 0, width: 480, height: 270 }] }, mixer: { program: 0 }, srtUri: null }

/** Answers each path of the API with its body; a path not listed answers 404. */
const reply = (answers: Record<string, unknown>) =>
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const body = answers[String(url).slice(API_URL.length)]
    return body === undefined ? { ok: false, status: 404, statusText: 'Not Found', json: async () => ({ error: 'no' }), text: async () => '' } : { ok: true, status: 200, json: async () => body }
  }))
afterEach(() => vi.unstubAllGlobals())

describe('roles in the status (ADR-0019)', () => {
  it('reads which group each screen shows and which is on air, and defaults to a from an older backend', async () => {
    reply({
      '/api/v1/groups/g1/playback': { ...playback, onAir: 'b', side: 'b', group: 'studio-g1-prv' },
      '/api/v1/groups/g1-prv/playback': { ...prvPlayback, onAir: 'b', side: 'a', group: 'studio-g1' },
    })
    const s = await replayStatus('g1')
    if (!s.running || !s.prv) throw new Error('expected a running replay with a PRV screen')
    expect([s.onAir, s.side, s.group]).toEqual(['b', 'b', 'studio-g1-prv'])
    expect([s.prv.onAir, s.prv.side, s.prv.group]).toEqual(['b', 'a', 'studio-g1'])
    vi.unstubAllGlobals()
    reply({ '/api/v1/groups/g1/playback': playback, '/api/v1/groups/g1-prv/playback': prvPlayback })
    const older = await replayStatus('g1')
    expect(older.running && [older.onAir, older.side]).toEqual(['a', 'a'])
  })
  it('takes with a POST on the replay set, and answers the roles', async () => {
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } }) }))
    vi.stubGlobal('fetch', f)
    const { takeReplay } = await import('./replaySetsApi')
    expect(await takeReplay('rs-1')).toEqual({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } })
    expect(f).toHaveBeenCalledWith(`${API_URL}/api/v1/replay-sets/rs-1/take`, expect.objectContaining({ method: 'POST' }))
  })
})

describe('replayStatus', () => {
  it('resolves programPath against the API like the other paths', async () => {
    reply({ '/api/v1/groups/g1/playback': playback, '/api/v1/groups/g1-prv/playback': prvPlayback })
    const s = await replayStatus('g1')
    if (!s.running) throw new Error('expected a running replay')
    expect(s.programUrl).toBe(`${API_URL}/api/v1/strom/whep/pgm`)
    expect(s.strip).toEqual({ url: `${API_URL}/api/v1/strom/whep/strip`, width: 960, height: 270, tiles: [{ index: 0, x: 0, y: 0, width: 480, height: 270 }, { index: 1, x: 480, y: 0, width: 480, height: 270 }] })
    expect(s.sources).toEqual([{ index: 0, label: 'Camera 1' }, { index: 1, label: 'Camera 2' }])
  })

  it('has no programUrl from a backend that does not send programPath', async () => {
    const { programPath: _omit, ...older } = playback
    reply({ '/api/v1/groups/g1/playback': older, '/api/v1/groups/g1-prv/playback': prvPlayback })
    const s = await replayStatus('g1')
    expect(s.running && s.programUrl).toBeNull()
  })

  it('carries PRV\'s flow with it: its own group, program, strip and strip switcher (ADR-0013)', async () => {
    reply({ '/api/v1/groups/g1/playback': playback, '/api/v1/groups/g1-prv/playback': prvPlayback })
    const s = await replayStatus('g1')
    if (!s.running || !s.prv) throw new Error('expected a running replay with a PRV flow')
    expect(s.flowId).toBe('f1')
    expect(s.prv).toMatchObject({ flowId: 'f2', group: 'studio-g1-prv', programUrl: `${API_URL}/api/v1/strom/whep/prv`, mixer: { program: 0 } })
    expect(s.prv.strip?.url).toBe(`${API_URL}/api/v1/strom/whep/pstrip`)
    expect(s.outdated).toBe(false)
  })

  it('says the replay is outdated when it has no PRV flow: it was started before they were two flows', async () => {
    reply({ '/api/v1/groups/g1/playback': playback, '/api/v1/groups/g1-prv/playback': { running: false } })
    const s = await replayStatus('g1')
    expect(s).toMatchObject({ running: true, prv: null, outdated: true })
  })

  it('says the same when asking for PRV fails, and does not ask for PRV of a replay that does not run', async () => {
    reply({ '/api/v1/groups/g1/playback': playback })
    expect(await replayStatus('g1')).toMatchObject({ prv: null, outdated: true })
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ running: false }) }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await replayStatus('g2')).toEqual({ running: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('programLabel', () => {
  it('names the source on air, a clip player too, and nothing when unknown', async () => {
    reply({ '/api/v1/groups/g1/playback': playback, '/api/v1/groups/g1-prv/playback': prvPlayback })
    const s = await replayStatus('g1')
    if (!s.running) throw new Error('expected a running replay')
    expect(programLabel(s, { program: 1 })).toBe('Camera 2')
    expect(programLabel(s, { program: 2 })).toBe('Clip')
    expect(programLabel(s, { program: null })).toBeNull()
    expect(programLabel(s, { program: 9 })).toBeNull()
  })
})

describe('the two flows of a replay', () => {
  it('addresses PRV\'s flow by the replay\'s id with -prv', () => {
    expect(prvGroupOf('rs-1')).toBe('rs-1-prv')
  })

  it('cuts a flow\'s camera to its program, in the flow the id names', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ program: 2 }) }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await cutToProgram(prvGroupOf('g1'), 2)).toEqual({ program: 2 })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(String(url)).toBe(`${API_URL}/api/v1/groups/g1-prv/playback/program`)
    expect(init).toMatchObject({ method: 'PUT', body: JSON.stringify({ source: 2 }) })
  })
})

describe('withoutSharedProduction', () => {
  const l = (...labels: string[]) => labels.map((label) => ({ label }))
  it('cuts the production name every camera starts with', () => {
    expect(withoutSharedProduction(l('Demo Production – Skate 1', 'Demo Production – Skate 2')).map((x) => x.label)).toEqual(['Skate 1', 'Skate 2'])
  })
  it('keeps a lone camera, mixed productions and labels without a prefix as they are', () => {
    expect(withoutSharedProduction(l('Demo Production – Skate 1'))).toEqual(l('Demo Production – Skate 1'))
    expect(withoutSharedProduction(l('A – Cam 1', 'B – Cam 2'))).toEqual(l('A – Cam 1', 'B – Cam 2'))
    expect(withoutSharedProduction(l('Camera 1', 'Camera 2'))).toEqual(l('Camera 1', 'Camera 2'))
  })
})

describe('stopReplay', () => {
  afterEach(() => vi.useRealTimers())

  it('sends DELETE and answers a stopped replay', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ running: false }) }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await stopReplay('g1')).toEqual({ running: false })
    expect(fetchMock).toHaveBeenCalledWith(`${API_URL}/api/v1/groups/g1/playback`, expect.objectContaining({ method: 'DELETE' }))
  })

  it('gives up after its time limit when the API never answers, with an error, and the limit is longer than the API\'s own 30 s', async () => {
    vi.useFakeTimers()
    // A fetch that never answers but, like the browser's, rejects when its request is aborted.
    vi.stubGlobal('fetch', vi.fn((_url: string, init: { signal: AbortSignal }) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))))
    expect(STOP_TIMEOUT_MS).toBeGreaterThan(30_000)
    const out = stopReplay('g1').then(() => 'answered', (e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(STOP_TIMEOUT_MS - 1)
    let settled = false
    void out.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await out).toMatch(/did not answer within 40 s/)
  })

  it('throws the API\'s error message when it answers an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, statusText: 'Bad Gateway', json: async () => ({ error: 'Strom could not be reached: down' }) })))
    await expect(stopReplay('g1')).rejects.toThrow('Strom could not be reached: down')
  })
})
