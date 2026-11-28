import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_URL } from './api'
import { replayStatus } from './replayApi'
import { programLabel } from './useProgramAngle'

const playback = {
  running: true,
  flowId: 'f1',
  state: 'playing',
  group: 'g1',
  stromPath: '/api/v1/strom',
  previewPath: '/api/v1/strom/whep/pvw',
  programPath: '/api/v1/strom/whep/pgm',
  sources: [
    { index: 0, label: 'Camera 1', path: '/api/v1/strom/whep/s0' },
    { index: 1, label: 'Camera 2', path: '/api/v1/strom/whep/s1' },
  ],
  clipPlayers: [{ player: 'a', index: 2, label: 'Clip A' }],
  mixer: { program: 1, preview: 0 },
  liveMarginMs: 1000,
  srtUri: null,
  outdated: false,
}

const reply = (body: unknown) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => body }))
afterEach(() => vi.unstubAllGlobals())

describe('replayStatus', () => {
  it('resolves programPath against the API like the other paths', async () => {
    reply(playback)
    const s = await replayStatus('g1')
    if (!s.running) throw new Error('expected a running replay')
    expect(s.programUrl).toBe(`${API_URL}/api/v1/strom/whep/pgm`)
    expect(s.previewUrl).toBe(`${API_URL}/api/v1/strom/whep/pvw`)
    expect(s.sources[1]?.url).toBe(`${API_URL}/api/v1/strom/whep/s1`)
  })
  it('has no programUrl from a backend that does not send programPath', async () => {
    const { programPath: _omit, ...older } = playback
    reply(older)
    const s = await replayStatus('g1')
    expect(s.running && s.programUrl).toBeNull()
  })
})

describe('programLabel', () => {
  it('names the source on air, a clip player too, and nothing when unknown', async () => {
    reply(playback)
    const s = await replayStatus('g1')
    if (!s.running) throw new Error('expected a running replay')
    expect(programLabel(s, { program: 1, preview: 0 })).toBe('Camera 2')
    expect(programLabel(s, { program: 2, preview: 0 })).toBe('Clip A')
    expect(programLabel(s, { program: null, preview: 0 })).toBeNull()
    expect(programLabel(s, { program: 9, preview: 0 })).toBeNull()
  })
})
