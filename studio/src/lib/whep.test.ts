import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectWhep, WHEP_DISCONNECT_GRACE_MS } from './whep'

type State = 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed'
let pc: FakePc

class FakePc {
  connectionState: State = 'connected'
  iceGatheringState = 'complete'
  localDescription = { sdp: 'offer' }
  onconnectionstatechange: (() => void) | null = null
  ontrack: unknown = null
  closed = false
  constructor() {
    pc = this
  }
  addTransceiver() {}
  addEventListener() {}
  removeEventListener() {}
  async createOffer() {
    return { type: 'offer', sdp: 'offer' }
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  close() {
    this.closed = true
  }
  go(state: State) {
    this.connectionState = state
    this.onconnectionstatechange?.()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('RTCPeerConnection', FakePc)
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { method?: string }) => (init?.method === 'POST' ? new Response('answer', { status: 201 }) : new Response('{}', { status: 404 }))))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('connectWhep reports a lost connection', () => {
  it('when the browser says it failed, once', async () => {
    const onLost = vi.fn()
    await connectWhep('http://strom.test/whep/a', () => {}, onLost)
    pc.go('failed')
    pc.go('failed')
    expect(onLost).toHaveBeenCalledTimes(1)
  })

  it('when it stays disconnected for the grace period, but not when it comes back', async () => {
    const onLost = vi.fn()
    await connectWhep('http://strom.test/whep/a', () => {}, onLost)
    pc.go('disconnected')
    await vi.advanceTimersByTimeAsync(WHEP_DISCONNECT_GRACE_MS - 1)
    pc.go('connected')
    await vi.advanceTimersByTimeAsync(WHEP_DISCONNECT_GRACE_MS * 2)
    expect(onLost).not.toHaveBeenCalled()
    pc.go('disconnected')
    await vi.advanceTimersByTimeAsync(WHEP_DISCONNECT_GRACE_MS)
    expect(onLost).toHaveBeenCalledTimes(1)
  })

  it('not for a connection that was closed on purpose', async () => {
    const onLost = vi.fn()
    const stop = await connectWhep('http://strom.test/whep/a', () => {}, onLost)
    stop()
    pc.go('failed')
    pc.go('disconnected')
    await vi.advanceTimersByTimeAsync(WHEP_DISCONNECT_GRACE_MS * 2)
    expect(onLost).not.toHaveBeenCalled()
    expect(pc.closed).toBe(true)
  })
})

describe('connectWhep with the audio tracks apart (#272)', () => {
  it('asks for one receive-only audio transceiver per track and hands the tracks over in that order, after the answer', async () => {
    const asked: string[] = []
    vi.spyOn(FakePc.prototype, 'addTransceiver').mockImplementation(((kind: string) => {
      asked.push(kind)
      return { receiver: { track: `${kind}${asked.length - 1}` } }
    }) as never)
    vi.stubGlobal('MediaStream', class {
      constructor(public tracks: unknown[]) {}
    })
    const onStream = vi.fn()
    await connectWhep('http://strom.test/whep/a', onStream, undefined, 3)
    expect(asked).toEqual(['video', 'audio', 'audio', 'audio'])
    expect(onStream).toHaveBeenCalledTimes(1)
    expect(onStream.mock.calls[0]![1]).toEqual(['audio1', 'audio2', 'audio3'])
    expect(onStream.mock.calls[0]![0].tracks).toEqual(['video0', 'audio1', 'audio2', 'audio3'])
  })
})
