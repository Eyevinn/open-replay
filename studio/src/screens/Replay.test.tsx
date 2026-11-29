import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { running, apiVersion } = vi.hoisted(() => {
  const running = {
    running: true as const,
    stromUrl: 'http://api.test/strom',
    flowId: 'f1',
    state: 'playing',
    group: 'g1',
    previewUrl: '',
    programUrl: null,
    sources: [],
    clipPlayers: [],
    mixer: { program: 0, preview: 1 },
    liveMarginMs: 1000,
    srtUri: null,
    outdated: false,
  }
  return { running, apiVersion: { v: 2 as 1 | 2 | undefined } }
})

vi.mock('../lib/replayApi', () => ({
  replayStatus: vi.fn().mockResolvedValue(running),
  startReplay: vi.fn(),
  stopReplay: vi.fn(),
  playlistRun: vi.fn().mockResolvedValue({ running: false }),
}))
vi.mock('../lib/replayV3/useReplayV3', () => ({
  useReplayApi: () => (apiVersion.v ? { version: apiVersion.v, features: [] } : undefined),
  useReplayClient: () => ({ subscribe: () => () => {}, getView: () => ({ connected: true, motion: { speed: null, live: null, cue: null, ramping: false, ramp: null, cursor: null }, onAir: { behindLiveMs: null, behindLiveEstimateMs: null, ageMs: null }, range: { start: null, liveEdge: null, liveEdgeEstimate: null, end: null }, liveMargin: { ms: null, source: null }, grid: { outputFrameNs: null, sourceFrameNs: null } }) }),
  useReplayView: (c: { getView: () => unknown }) => c.getView(),
}))
vi.mock('../state/store', () => ({
  actions: {},
  useData: () => ({ settings: {}, marks: [], clips: [], playlists: [], library: { status: 'loading' }, groups: [{ id: 'g1', name: 'Semi-final', members: [], rule: null, createdAt: 0, lastOpenedAt: null }], outputs: [] }),
}))

import { Replay } from './Replay'

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  apiVersion.v = 2
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the replay route while a replay runs', () => {
  it('shows the new page instead of the earlier operator screen', async () => {
    render(<Replay groupId="g1" />)
    expect(await screen.findByText('Connected')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Semi-final')
    expect(screen.queryByText('earlier operator screen')).toBeNull()
    expect(screen.queryByText('Stop replay')).toBeNull() // Stop is on the group's detail screen
  })

  it('says so, and points to the group screen, when Strom has only the first replay API', async () => {
    apiVersion.v = 1
    render(<Replay groupId="g1" />)
    await waitFor(() => expect(screen.getByText(/only the first replay API/)).toBeTruthy())
    expect(screen.getByRole('link', { name: "the group's screen" }).getAttribute('href')).toBe('#/groups/g1')
    expect(screen.queryByText('Stop replay')).toBeNull()
  })
})
