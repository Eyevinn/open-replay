// Take: only the Take call is the failure. A status read that fails after a good Take must not read as "Could not Take" (the operator would retry and swap back).
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { page } = vi.hoisted(() => ({ page: { take: null as null | { run: () => Promise<unknown> } } }))
vi.mock('../lib/replayV3/client', async () => {
  const { makeView } = await import('../replayPage/testView')
  class ReplayV3Client {
    view = { ...makeView(), angles: [] }
    start() {}
    dispose() {}
    subscribe = () => () => {}
    getView = () => this.view
  }
  return { ReplayV3Client, detectReplayApi: async () => ({ version: 2, features: [] }) }
})
vi.mock('../lib/replayApi', async (orig) => ({ ...(await orig<typeof import('../lib/replayApi')>()), replayStatus: vi.fn() }))
vi.mock('../lib/replaySetsApi', async (orig) => ({ ...(await orig<typeof import('../lib/replaySetsApi')>()), takeReplay: vi.fn(), moveStrip: vi.fn() }))
vi.mock('../state/store', () => ({ actions: { setCameras: vi.fn() }, loadLibrary: vi.fn(), useData: () => ({ clips: [], marks: [], playlists: [], tally: false, library: { status: 'loading' }, settings: { markTags: [] }, outputs: [] }) }))
vi.mock('../lib/meters/useProgramMeters', () => ({ useProgramMeters: () => null }))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../replayPage/ReplayPage', () => ({
  ReplayPage: (p: { take: { run: () => Promise<unknown> } }) => {
    page.take = p.take
    return <div />
  },
}))

import { RunningReplay } from './RunningReplay'
import * as replayApi from '../lib/replayApi'
import * as sets from '../lib/replaySetsApi'
import { getOverlayState, resetOverlays } from '../replayPage/overlays/overlayStore'

const flow = (group: string, side: 'a' | 'b') => ({
  stromUrl: 'http://api.test/strom', flowId: 'f1', state: 'playing', group, side, onAir: 'a', programUrl: null, strip: null, sources: [], cameras: [],
  clipPlayers: [{ player: 'a', index: 3 }], mixer: { program: 0 }, liveMarginMs: 1000, srtUri: null, outdated: false,
})
const status = { running: true, ...flow('g1', 'a'), prv: flow('g1-prv', 'b') } as never
const toastText = () => getOverlayState().toast.text

beforeEach(() => {
  page.take = null
  vi.useFakeTimers()
  localStorage.clear()
  vi.mocked(sets.moveStrip).mockResolvedValue({} as never)
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function mount(onStatus = vi.fn()) {
  render(<RunningReplay groupId="g1" title="G" status={status} fallback={<p>fallback</p>} onStatus={onStatus} />)
  await vi.waitFor(() => expect(page.take).not.toBeNull())
  return onStatus
}

describe('Take and the status read after it', () => {
  it('a status read that fails after a good Take is retried once, and never says the Take failed', async () => {
    vi.mocked(sets.takeReplay).mockResolvedValue({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } })
    vi.mocked(replayApi.replayStatus).mockResolvedValue(status)
    const onStatus = await mount()
    vi.mocked(replayApi.replayStatus).mockReset()
    vi.mocked(replayApi.replayStatus).mockRejectedValueOnce(new Error('gateway')).mockResolvedValue(status)
    await act(async () => {
      void page.take!.run()
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(sets.takeReplay).toHaveBeenCalledTimes(1)
    expect(replayApi.replayStatus).toHaveBeenCalledTimes(2)
    expect(onStatus).toHaveBeenCalledWith(status)
    expect(toastText()).not.toContain('Could not Take')
  })

  it('when the read keeps failing it says the Take went through, not that it failed', async () => {
    vi.mocked(sets.takeReplay).mockResolvedValue({ onAir: 'b', roles: { pgm: 'b', prv: 'a' } })
    await mount()
    vi.mocked(replayApi.replayStatus).mockRejectedValue(new Error('gateway'))
    await act(async () => {
      void page.take!.run()
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(toastText()).toMatch(/^Taken, but could not read/)
    expect(toastText()).not.toContain('Could not Take')
  })

  it('a failed Take call is still "Could not Take"', async () => {
    vi.mocked(sets.takeReplay).mockRejectedValue(new Error('Strom said no'))
    await mount()
    await act(async () => {
      void page.take!.run()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(toastText()).toBe('Could not Take: Strom said no')
  })

  it('after the 12 s limit the status is read once more, so a late swap is seen', async () => {
    vi.mocked(sets.takeReplay).mockImplementation(() => new Promise(() => undefined))
    const onStatus = await mount()
    vi.mocked(replayApi.replayStatus).mockResolvedValue(status)
    await act(async () => {
      void page.take!.run()
      await vi.advanceTimersByTimeAsync(12_001)
    })
    expect(onStatus).toHaveBeenCalledWith(status) // (the page's own 3 s poll reads the status too, but never hands it to onStatus)
  })
})
