import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeWebSocket, installFakeSocket } from '../replayShared/fakeSocket'
import { ReplayV3Client } from './client'
import type { Command } from './types'

const cue: Command = { cmd: 'cue', in: { t: '1800000000000000000' }, out: { t: '1800000004000000000' }, clipId: 'clip-1' }
const client = () => new ReplayV3Client({ baseUrl: 'http://api.test/api/v1/strom', flowId: 'f1', group: 'studio-g1-a' })

describe('a cue with a clipId sent straight to Strom', () => {
  beforeEach(() => installFakeSocket())
  afterEach(() => vi.unstubAllGlobals())

  it('leaves the clipId out over the WebSocket, since Strom refuses a field it does not know', () => {
    const c = client()
    c.start()
    const ws = FakeWebSocket.last()
    ws.open()
    c.send(cue).catch(() => undefined)
    expect(ws.sent).toHaveLength(1)
    expect(ws.sent[0]).toMatchObject({ cmd: 'cue', in: cue.in, out: cue.out })
    expect(ws.sent[0]).not.toHaveProperty('clipId')
    c.dispose()
  })

  it('leaves the clipId out over REST, when the socket is not open', async () => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetched)
    await client().send(cue)
    expect(fetched).toHaveBeenCalledTimes(1)
    const body = JSON.parse(fetched.mock.calls[0]![1].body as string) as Record<string, unknown>
    expect(body).toMatchObject({ cmd: 'cue', in: cue.in, out: cue.out })
    expect(body).not.toHaveProperty('clipId')
  })
})
