import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openSocketFor, ReplayStateClient, socketUrl } from './client'
import { FakeWebSocket, installFakeSocket, sharedState } from './fakeSocket'
import { SharedCommandError } from './state'

beforeEach(() => {
  vi.useFakeTimers()
  installFakeSocket()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const start = () => {
  const c = new ReplayStateClient({ replayId: 'rs-1', url: 'ws://api.test/ws' })
  c.start()
  const ws = FakeWebSocket.last()
  ws.open()
  return { c, ws }
}

describe('the address', () => {
  it('is the replay set\'s socket under /api/v1, as ws', () => {
    expect(socketUrl('rs 1', 'http://studio.test/app')).toMatch(/^ws:\/\/[^/]+\/api\/v1\/replay-sets\/rs%201\/ws$/)
    expect(socketUrl('x', 'https://studio.test/')).toMatch(/^wss?:\/\/[^/]+\/api\/v1\/replay-sets\/x\/ws$/)
  })
})

describe('library notices (#276)', () => {
  const all = ['marks', 'clips', 'playlists', 'tags']
  it('hands the named lists to the listener and leaves the count of the changes alone', () => {
    const { c, ws } = start()
    ws.receive({ type: 'snapshot', seq: 1, state: sharedState() })
    const heard = vi.fn()
    c.onLibrary(heard)
    ws.receive({ type: 'library', groupId: 'rs-1', lists: ['clips', 'playlists'] })
    expect(heard.mock.calls).toEqual([[['clips', 'playlists']]])
    ws.receive({ type: 'change', seq: 2, changes: [{ path: 'activeScreen', value: 'pgm' }] })
    expect(c.getView().state?.activeScreen).toBe('pgm')
    expect(ws.sent).toEqual([])
  })
  it('asks for all four at the first snapshot of each connection, not at one after a resync', () => {
    const c = new ReplayStateClient({ replayId: 'rs-1', url: 'ws://api.test/ws' })
    const heard = vi.fn()
    c.onLibrary(heard)
    c.start()
    const ws = FakeWebSocket.last()
    ws.open()
    ws.receive({ type: 'snapshot', seq: 1, state: sharedState() })
    expect(heard.mock.calls).toEqual([[all]])
    ws.receive({ type: 'snapshot', seq: 2, state: sharedState() })
    expect(heard).toHaveBeenCalledTimes(1)
    ws.drop()
    vi.advanceTimersByTime(1000)
    const again = FakeWebSocket.last()
    expect(again).not.toBe(ws)
    again.open()
    expect(heard).toHaveBeenCalledTimes(1)
    again.receive({ type: 'snapshot', seq: 1, state: sharedState() })
    expect(heard.mock.calls).toEqual([[all], [all]])
    // Disposed and started again (React does this in development): a new connection too.
    c.dispose()
    c.start()
    FakeWebSocket.last().open()
    FakeWebSocket.last().receive({ type: 'snapshot', seq: 1, state: sharedState() })
    expect(heard).toHaveBeenCalledTimes(3)
    c.dispose()
  })
})

describe('snapshot and change', () => {
  it('is not connected until the snapshot has come, then shows the state', () => {
    const { c, ws } = start()
    expect(c.getView()).toEqual({ connected: false, state: null })
    ws.receive({ type: 'snapshot', seq: 12, state: sharedState({ pgm: 1 }) })
    expect(c.getView().connected).toBe(true)
    expect(c.getView().state?.screens.pgm.input).toBe(1)
  })
  it('applies a change to its leaves, tells the listeners, and keeps the rest', () => {
    const { c, ws } = start()
    const seen = vi.fn()
    c.subscribe(seen)
    ws.receive({ type: 'snapshot', seq: 1, state: sharedState({ pgm: 0, prv: 2 }) })
    seen.mockClear()
    ws.receive({ type: 'change', seq: 2, changes: [{ path: 'screens.pgm.input', value: 3 }, { path: 'activeScreen', value: 'pgm' }] })
    const s = c.getView().state!
    expect([s.screens.pgm.input, s.screens.prv.input, s.activeScreen]).toEqual([3, 2, 'pgm'])
    expect(seen).toHaveBeenCalledTimes(1)
  })
  it('takes a null as a value, and ignores a change before any snapshot and one it has seen', () => {
    const { c, ws } = start()
    ws.receive({ type: 'change', seq: 1, changes: [{ path: 'activeScreen', value: 'pgm' }] })
    expect(c.getView().state).toBeNull()
    ws.receive({ type: 'snapshot', seq: 5, state: sharedState({ pgm: 1 }) })
    ws.receive({ type: 'change', seq: 5, changes: [{ path: 'screens.pgm.input', value: 9 }] })
    expect(c.getView().state?.screens.pgm.input).toBe(1)
    ws.receive({ type: 'change', seq: 6, changes: [{ path: 'screens.pgm.input', value: null }] })
    expect(c.getView().state?.screens.pgm.input).toBeNull()
  })
  it('asks for a new snapshot when a message was missed, ignores changes until it comes, then carries on', () => {
    const { c, ws } = start()
    ws.receive({ type: 'snapshot', seq: 1, state: sharedState({ pgm: 0 }) })
    ws.receive({ type: 'change', seq: 3, changes: [{ path: 'screens.pgm.input', value: 7 }] }) // 2 was missed
    expect(ws.sent).toEqual([{ cmd: 'resync' }])
    expect(c.getView().state?.screens.pgm.input).toBe(0)
    ws.receive({ type: 'change', seq: 4, changes: [{ path: 'screens.pgm.input', value: 8 }] })
    expect(ws.sent).toHaveLength(1)
    expect(c.getView().state?.screens.pgm.input).toBe(0)
    ws.receive({ type: 'snapshot', seq: 5, state: sharedState({ pgm: 2 }) })
    expect(c.getView().state?.screens.pgm.input).toBe(2)
    ws.receive({ type: 'change', seq: 6, changes: [{ path: 'screens.pgm.input', value: 3 }] })
    expect(c.getView().state?.screens.pgm.input).toBe(3)
  })
  it('does not let a change write to the prototype', () => {
    const { c, ws } = start()
    ws.receive({ type: 'snapshot', seq: 1, state: sharedState() })
    ws.receive({ type: 'change', seq: 2, changes: [{ path: '__proto__.polluted', value: true }] })
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(c.getView().connected).toBe(true)
  })
})

describe('reconnect', () => {
  it('shows not connected when the socket drops, without an error, then connects again and takes the new snapshot', () => {
    const { c, ws } = start()
    ws.receive({ type: 'snapshot', seq: 1, state: sharedState({ pgm: 0 }) })
    ws.drop()
    expect(c.getView().connected).toBe(false)
    expect(FakeWebSocket.all).toHaveLength(1)
    vi.advanceTimersByTime(1000)
    expect(FakeWebSocket.all).toHaveLength(2)
    const again = FakeWebSocket.last()
    again.open()
    again.receive({ type: 'snapshot', seq: 40, state: sharedState({ pgm: 2 }) })
    expect(c.getView()).toMatchObject({ connected: true, state: { screens: { pgm: { input: 2 } } } })
    // the sequence restarts from the new snapshot
    again.receive({ type: 'change', seq: 41, changes: [{ path: 'screens.pgm.input', value: 1 }] })
    expect(c.getView().state?.screens.pgm.input).toBe(1)
  })
  it('backs off while the server is not there, up to 10 s, and stops when disposed', () => {
    const c = new ReplayStateClient({ replayId: 'rs-1', url: 'ws://api.test/ws' })
    c.start()
    const gaps: number[] = []
    for (let i = 0; i < 6; i++) {
      const n = FakeWebSocket.all.length
      FakeWebSocket.last().close()
      let waited = 0
      while (FakeWebSocket.all.length === n) {
        vi.advanceTimersByTime(500)
        waited += 500
      }
      gaps.push(waited)
    }
    expect(gaps).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000])
    c.dispose()
    const n = FakeWebSocket.all.length
    vi.advanceTimersByTime(60_000)
    expect(FakeWebSocket.all).toHaveLength(n)
  })
})

describe('commands', () => {
  it('sends the command with its own seq and a client_ref, and resolves with the ack\'s result', async () => {
    const { c, ws } = start()
    const p = c.command('cut', { screen: 'pgm', source: 2 })
    expect(ws.sent[0]).toMatchObject({ cmd: 'cut', screen: 'pgm', source: 2, seq: 1 })
    expect(typeof ws.sent[0]!['client_ref']).toBe('string')
    ws.receive({ type: 'ack', seq: 1, client_ref: ws.sent[0]!['client_ref'], cmd: 'cut', result: { program: 2 } })
    expect(await p).toEqual({ program: 2 })
  })
  it('rejects with the status and message of an error reply', async () => {
    const { c, ws } = start()
    const p = c.command('take')
    ws.receive({ type: 'error', seq: 1, client_ref: null, cmd: 'take', code: 'conflict', status: 409, error: 'A Take is running.' })
    await expect(p).rejects.toMatchObject({ message: 'A Take is running.', status: 409, code: 'conflict' })
  })
  it('rejects a command in flight when the connection drops, and does not retry it', async () => {
    const { c, ws } = start()
    const p = c.command('take')
    ws.drop()
    const e = await p.catch((x: unknown) => x)
    expect(e).toBeInstanceOf(SharedCommandError)
    expect(e).toMatchObject({ code: 'connection_closed', status: 0 })
    vi.advanceTimersByTime(1000)
    expect(FakeWebSocket.last().sent).toEqual([])
  })
  it('rejects when the socket is not open, and gives up when the replay does not answer', async () => {
    const c = new ReplayStateClient({ replayId: 'rs-1', url: 'ws://api.test/ws' })
    c.start()
    await expect(c.command('take')).rejects.toMatchObject({ code: 'connection_closed' })
    FakeWebSocket.last().open()
    const p = c.command('take').catch((x: unknown) => x)
    vi.advanceTimersByTime(8001)
    expect(await p).toMatchObject({ code: 'timeout' })
  })
  it('is found by replay id only while it is open', () => {
    const c = new ReplayStateClient({ replayId: 'rs-9', url: 'ws://api.test/ws' })
    c.start()
    expect(openSocketFor('rs-9')).toBeNull()
    FakeWebSocket.last().open()
    expect(openSocketFor('rs-9')).toBe(c)
    c.dispose()
    expect(openSocketFor('rs-9')).toBeNull()
  })
})
