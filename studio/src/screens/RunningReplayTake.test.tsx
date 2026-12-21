// ADR-0019: connections belong to the physical groups, not the screens. A Take only re-points which group each screen shows, so no client is
// made, closed or reconnected, and the screen that takes a group over reads its view in the same render (no unknown state, no flicker).
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { made, disposed, seen } = vi.hoisted(() => ({ made: [] as string[], disposed: [] as string[], seen: [] as { pgm: string; prv: string; pgmProgram: string; prvProgram: string }[] }))

vi.mock('../lib/replayV3/client', async () => {
  const { makeView } = await import('../replayPage/testView')
  class ReplayV3Client {
    group: string
    view: object
    constructor(o: { group: string }) {
      this.group = o.group
      this.view = { ...makeView(), angles: [] }
      made.push(o.group)
    }
    start() {}
    setRoute() {}
    dispose() {
      disposed.push(this.group)
    }
    subscribe = () => () => {}
    getView = () => this.view
  }
  return { ReplayV3Client, detectReplayApi: async () => ({ version: 2, features: [] }) }
})
vi.mock('../lib/replayApi', async (orig) => ({ ...(await orig<typeof import('../lib/replayApi')>()), replayStatus: vi.fn() }))
vi.mock('../state/store', () => ({ actions: { setCameras: vi.fn() }, loadLibrary: vi.fn(), useData: () => ({ clips: [], marks: [], playlists: [], tally: false, library: { status: 'loading' }, settings: { markTags: [] }, outputs: [] }) }))
vi.mock('../lib/meters/useProgramMeters', () => ({ useProgramMeters: () => null }))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../replayPage/ReplayPage', () => ({
  ReplayPage: (p: { client: { group: string }; prvClient: { group: string }; programClient: { group: string }; prvAngles: { groupId: string } }) => {
    seen.push({ pgm: p.client.group, prv: p.prvClient.group, pgmProgram: p.programClient.group, prvProgram: p.prvClient.group })
    return <div />
  },
}))

import { RunningReplay } from './RunningReplay'
import { useMixerPoll } from '../lib/useProgramAngle'
import * as replayApi from '../lib/replayApi'
import { act, renderHook } from '@testing-library/react'

const flow = (group: string, side: 'a' | 'b', onAir: 'a' | 'b') => ({
  stromUrl: 'http://api.test/strom', flowId: 'f1', state: 'playing', group, side, onAir, programUrl: null, strip: null, sources: [], cameras: [],
  clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
})
// PGM screen first, PRV under `prv`; group `g1` is side a, `g1-prv` is side b, always.
const before = { running: true, ...flow('g1', 'a', 'a'), prv: flow('g1-prv', 'b', 'a') } as never
const after = { running: true, ...flow('g1-prv', 'b', 'b'), prv: flow('g1', 'a', 'b') } as never

beforeEach(() => {
  made.length = 0
  disposed.length = 0
  seen.length = 0
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('a Take re-points the screens and touches no connection', () => {
  it('makes four clients once, and none is made or closed by a Take', async () => {
    const { rerender } = render(<RunningReplay groupId="g1" title="G" status={before} fallback={<p>fallback</p>} onStatus={() => {}} />)
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect([...made].sort()).toEqual(['g1', 'g1-a', 'g1-prv', 'g1-prv-a'])
    expect(seen.at(-1)).toMatchObject({ pgm: 'g1', prv: 'g1-prv' })
    const renders = seen.length
    made.length = 0
    rerender(<RunningReplay groupId="g1" title="G" status={after} fallback={<p>fallback</p>} onStatus={() => {}} />)
    expect(made).toEqual([])
    expect(disposed).toEqual([])
    // The very first render after the status change already shows the other group's client on each screen.
    expect(seen[renders]).toMatchObject({ pgm: 'g1-prv', prv: 'g1' })
    expect(seen.slice(renders).every((s) => s.pgm === 'g1-prv' && s.prv === 'g1')).toBe(true)
  })
})

describe('a mixer poll that began before a Take is dropped', () => {
  it('keeps the mixers the Take set when the old answer arrives afterwards', async () => {
    vi.useFakeTimers()
    let answer!: (s: unknown) => void
    vi.mocked(replayApi.replayStatus).mockImplementation(() => new Promise((r) => (answer = r)) as never)
    const mk = (onAir: 'a' | 'b', pgm: number, prv: number) => ({ running: true, ...flow('g1', 'a', onAir), mixer: { program: pgm }, prv: { ...flow('g1-prv', 'b', onAir), mixer: { program: prv } } }) as never
    const { result, rerender } = renderHook(({ s }) => useMixerPoll('g1', s, { fallbackMs: 1000 }), { initialProps: { s: mk('a', 1, 2) } })
    await act(async () => {
      vi.advanceTimersByTime(1000)
    }) // a poll is in flight, asked before the Take
    rerender({ s: mk('b', 2, 1) }) // the Take: the status says the screens are swapped
    expect(result.current[0]).toEqual({ pgm: { program: 2 }, prv: { program: 1 } })
    await act(async () => answer({ running: true, mixer: { program: 1 }, prv: { mixer: { program: 2 } } })) // the old roles arrive late
    expect(result.current[0]).toEqual({ pgm: { program: 2 }, prv: { program: 1 } })
    vi.useRealTimers()
  })
})
