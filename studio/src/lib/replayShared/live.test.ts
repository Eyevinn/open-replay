import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import { cueClip, cutToProgram } from '../replayApi'
import { setActiveScreen, takeReplay } from '../replaySetsApi'
import { ReplayStateClient } from './client'
import { FakeWebSocket, installFakeSocket } from './fakeSocket'
import { overSocket, screenOfGroup, transportRoute } from './live'

let calls: { method: string; path: string; json?: unknown }[]
beforeEach(() => {
  installFakeSocket()
  calls = []
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ method: init?.method ?? 'GET', path: String(url).replace(/^.*\/api\/v1/, ''), json: init?.body ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify({ rest: true }), { status: 200 })
  })
})
const started: ReplayStateClient[] = []
afterEach(() => {
  started.splice(0).forEach((c) => c.dispose())
  vi.unstubAllGlobals()
})

const open = () => {
  const c = new ReplayStateClient({ replayId: 'rs-1', url: 'ws://api.test/ws' })
  c.start()
  started.push(c)
  FakeWebSocket.last().open()
  return { c, ws: FakeWebSocket.last() }
}
const answer = (ws: FakeWebSocket, result: unknown, i = ws.sent.length - 1) => ws.receive({ type: 'ack', seq: ws.sent[i]!['seq'], cmd: ws.sent[i]!['cmd'], client_ref: null, result })

describe('a group id', () => {
  it('is PGM\'s flow by the replay\'s own id and PRV\'s by the id with -prv', () => {
    expect(screenOfGroup('rs-1')).toEqual({ replayId: 'rs-1', screen: 'pgm' })
    expect(screenOfGroup('rs-1-prv')).toEqual({ replayId: 'rs-1', screen: 'prv' })
  })
})

describe('with the socket open, the live commands go over it', () => {
  it('cuts, with the screen of the group', async () => {
    const { c, ws } = open()
    const p = cutToProgram('rs-1-prv', 2)
    expect(ws.sent[0]).toMatchObject({ cmd: 'cut', screen: 'prv', source: 2 })
    answer(ws, { program: 2 })
    expect(await p).toEqual({ program: 2 })
    expect(calls).toEqual([])
    c.dispose()
  })
  it('takes, and sets the active screen', async () => {
    const { ws } = open()
    const t = takeReplay('rs-1')
    expect(ws.sent[0]).toMatchObject({ cmd: 'take' })
    answer(ws, { onAir: 'b', roles: { pgm: 'b', prv: 'a' } })
    expect(await t).toMatchObject({ onAir: 'b' })
    const a = setActiveScreen('rs-1', 'pgm')
    expect(ws.sent[1]).toMatchObject({ cmd: 'active_screen', screen: 'pgm' })
    answer(ws, {})
    await a
    expect(calls).toEqual([])
  })
  it('cues a clip by its id, with the clip route\'s own fields', async () => {
    const { ws } = open()
    const p = cueClip('rs-1', 'clip-1', { play: true, speed: 0.5, program: true })
    expect(ws.sent[0]).toMatchObject({ cmd: 'cue', screen: 'pgm', clipId: 'clip-1', play: true, speed: 0.5, program: true })
    answer(ws, { player: 'a', clipId: 'clip-1', streamId: 's', playing: true })
    expect(await p).toMatchObject({ clipId: 'clip-1' })
    expect(calls).toEqual([])
  })
  it('sends a transport command of a screen\'s player and reads the answer as Strom\'s state', async () => {
    const { ws } = open()
    const p = transportRoute('rs-1', 'prv')({ cmd: 'seek', to: { t: '100' }, speed: 0 })!
    expect(ws.sent[0]).toMatchObject({ cmd: 'seek', screen: 'prv', to: { t: '100' }, speed: 0 })
    answer(ws, { motion: { speed: 0, live: false } })
    expect((await p).motion?.speed).toBe(0)
  })
  it('leaves the commands that are not on the socket to Strom\'s own socket', () => {
    open()
    expect(transportRoute('rs-1', 'pgm')({ cmd: 'speed', speed: 2 })).toBeNull()
    expect(transportRoute('rs-1', 'pgm')({ cmd: 'mark' })).toBeNull()
  })
  it('shows a refusal as the REST refusal: an ApiError with its status and message, and does not try REST', async () => {
    const { ws } = open()
    const p = cutToProgram('rs-1', 9).catch((e: unknown) => e)
    ws.receive({ type: 'error', seq: ws.sent[0]!['seq'], client_ref: null, cmd: 'cut', code: 'conflict', status: 409, error: 'A Take is running.' })
    const e = await p
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({ message: 'A Take is running.', status: 409 })
    expect(calls).toEqual([])
  })
})

describe('with the socket closed, the same calls go over REST, quietly', () => {
  it('uses the REST routes', async () => {
    await cutToProgram('rs-1', 2)
    await cutToProgram('rs-1-prv', 1)
    await takeReplay('rs-1')
    await setActiveScreen('rs-1', 'pgm')
    await cueClip('rs-1', 'clip-1', { play: false })
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'PUT /groups/rs-1/playback/program',
      'PUT /groups/rs-1-prv/playback/program',
      'POST /replay-sets/rs-1/take',
      'PUT /replay-sets/rs-1/active-screen',
      'PUT /groups/rs-1/playback/clip?player=a',
    ])
    expect(calls[3]!.json).toEqual({ screen: 'pgm' })
  })
  it('does so too while the socket is connecting or after it dropped, and a transport command is left to Strom', () => {
    const c = new ReplayStateClient({ replayId: 'rs-1', url: 'ws://api.test/ws' })
    c.start()
    started.push(c)
    expect(overSocket('rs-1', 'take')).toBeNull()
    FakeWebSocket.last().open()
    FakeWebSocket.last().drop()
    expect(overSocket('rs-1', 'take')).toBeNull()
    expect(transportRoute('rs-1', 'pgm')({ cmd: 'pause' })).toBeNull()
    c.dispose()
  })
})
