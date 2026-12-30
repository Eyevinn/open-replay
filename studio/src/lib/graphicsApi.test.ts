import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { graphicsApi, setDsk } from './graphicsApi'
import { ReplayStateClient } from './replayShared/client'
import { FakeWebSocket, installFakeSocket } from './replayShared/fakeSocket'

let calls: { method: string; path: string; json?: unknown }[]
beforeEach(() => {
  installFakeSocket()
  calls = []
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ method: init?.method ?? 'GET', path: String(url).replace(/^.*\/api\/v1/, ''), json: init?.body ? JSON.parse(init.body) : undefined })
    return new Response('{}', { status: 200 })
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('the graphics list', () => {
  it('is read, added to, changed and deleted on /graphics', async () => {
    await graphicsApi.list()
    await graphicsApi.create('Score bug', 'https://graphics.test/score')
    await graphicsApi.update('gfx/1', { name: 'Clock' })
    await graphicsApi.remove('gfx/1')
    expect(calls).toEqual([
      { method: 'GET', path: '/graphics', json: undefined },
      { method: 'POST', path: '/graphics', json: { name: 'Score bug', address: 'https://graphics.test/score' } },
      { method: 'PATCH', path: '/graphics/gfx%2F1', json: { name: 'Clock' } },
      { method: 'DELETE', path: '/graphics/gfx%2F1', json: undefined },
    ])
  })
})

describe('turning a layer on or off', () => {
  it('goes over the replay socket while it is open', async () => {
    const client = new ReplayStateClient({ replayId: 'rs-1', url: 'ws://api.test/ws' })
    client.start()
    try {
      const ws = FakeWebSocket.last()
      ws.open()
      const done = setDsk('rs-1', 2, true)
      expect(ws.sent[0]).toMatchObject({ cmd: 'dsk', layer: 2, enabled: true })
      ws.receive({ type: 'ack', seq: ws.sent[0]!['seq'], cmd: 'dsk', client_ref: null, result: {} })
      await done
      expect(calls).toEqual([])
    } finally {
      client.dispose()
    }
  })

  it('goes over PUT /replay-sets/:id/dsk while there is no socket', async () => {
    await setDsk('rs-1', 1, false)
    expect(calls).toEqual([{ method: 'PUT', path: '/replay-sets/rs-1/dsk', json: { layer: 1, enabled: false } }])
  })
})
