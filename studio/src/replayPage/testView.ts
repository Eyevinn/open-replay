import { vi } from 'vitest'
import { view } from '../lib/replayV3/normalize'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'

/** Tests only: a full, empty view (everything unknown), with `over` laid on top and `motion` / `onAir` merged one level. */
export function makeView(over: { connected?: boolean; motion?: Partial<ReplayView['motion']>; onAir?: Partial<ReplayView['onAir']> } = {}): ReplayView {
  const base = view({})
  return { ...base, connected: over.connected ?? true, motion: { ...base.motion, ...over.motion }, onAir: { ...base.onAir, ...over.onAir } }
}

/** Tests only: a replay client that shows `v` and records every command in `send`. */
export function fakeReplayClient(v: ReplayView = makeView()) {
  const send = vi.fn().mockResolvedValue({ motion: null, clientRef: null, mark: null })
  const client = { subscribe: () => () => {}, getView: () => v, send, setRoute: () => {} } as unknown as ReplayV3Client
  return { client, send }
}
