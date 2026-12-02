import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

/** The Studio served by the API (ADR-0010) calls its own origin: no address is set. */
describe('a Studio on the same origin as the API', () => {
  it('calls the API with a path of its own', async () => {
    vi.stubEnv('OPEN_REPLAY_API_URL', '')
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      return new Response(JSON.stringify({ connections: [] }), { status: 200 })
    })
    const { API_URL, api } = await import('./api')
    expect(API_URL).toBe('')
    await api('/tams-connections')
    expect(calls).toEqual(['/api/v1/tams-connections'])
  })

  it('still gives the replay screen whole addresses, so a WebSocket can be opened from them', async () => {
    vi.stubEnv('OPEN_REPLAY_API_URL', '')
    vi.stubGlobal('fetch', async () =>
      new Response(
        JSON.stringify({ running: true, flowId: 'f1', state: 'Playing', group: 'studio-g', stromPath: '/api/v1/strom/api/replay/f1/studio-g', programPath: '/api/v1/strom/whep/pgm', strip: { path: '/api/v1/strom/whep/strip', width: 480, height: 270, tiles: [{ index: 0, x: 0, y: 0, width: 480, height: 270 }] }, sources: [{ index: 0, label: 'A' }], mixer: { program: 0 }, liveMarginMs: null, srtUri: null, outdated: false }),
        { status: 200 },
      ),
    )
    const { replayStatus } = await import('./replayApi')
    const st = await replayStatus('g')
    if (!st.running) throw new Error('expected a running replay')
    expect(st.stromUrl).toBe(`${window.location.origin}/api/v1/strom/api/replay/f1/studio-g`)
    expect(st.stromUrl.replace(/^http/, 'ws')).toMatch(/^ws:\/\//)
    expect(st.programUrl).toBe(`${window.location.origin}/api/v1/strom/whep/pgm`)
    expect(st.prv?.stromUrl).toBe(`${window.location.origin}/api/v1/strom/api/replay/f1/studio-g`)
    expect(st.strip?.url).toBe(`${window.location.origin}/api/v1/strom/whep/strip`)
  })

  it('keeps the address it is given', async () => {
    vi.stubEnv('OPEN_REPLAY_API_URL', 'https://replay.example.com/')
    const { API_URL } = await import('./api')
    expect(API_URL).toBe('https://replay.example.com')
  })
})
