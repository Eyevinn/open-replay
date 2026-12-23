import { vi } from 'vitest'
import type { SharedRun } from './state'

/** Tests only: a WebSocket that the test drives (`open`, `receive`, `drop`) and reads (`sent`). */
export class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static all: FakeWebSocket[] = []
  readyState = 0
  sent: Record<string, unknown>[] = []
  onmessage: ((m: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onopen: (() => void) | null = null
  constructor(readonly url: string) {
    FakeWebSocket.all.push(this)
  }
  send(text: string) {
    this.sent.push(JSON.parse(text) as Record<string, unknown>)
  }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.()
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) })
  }
  drop() {
    this.close()
  }
  static last() {
    return FakeWebSocket.all[FakeWebSocket.all.length - 1]!
  }
}

export const installFakeSocket = () => {
  FakeWebSocket.all = []
  vi.stubGlobal('WebSocket', FakeWebSocket)
}

/** Tests only: the state a running replay has, with `over` laid on top of the screens' inputs and the active screen. */
export const sharedState = (over: { pgm?: number | null; prv?: number | null; active?: 'pgm' | 'prv'; onAir?: 'a' | 'b'; running?: boolean; inPoint?: { t: string; at: number } | null; clipEndAction?: 'freeze' | 'loop' | 'live'; pgmClip?: { id: string | null; camera: number | null } | null; prvClip?: { id: string | null; camera: number | null } | null; pgmRun?: SharedRun | null; prvRun?: SharedRun | null } = {}) => ({
  running: over.running ?? true,
  flowId: 'f1',
  onAir: over.onAir ?? 'a',
  activeScreen: over.active ?? 'prv',
  stripSet: 0,
  screens: {
    pgm: { side: 'a', input: over.pgm === undefined ? 0 : over.pgm, mode: { state: 'live', speed: 1, behindLiveMs: null }, clip: over.pgmClip ?? null, setSpeed: 1, playlist: over.pgmRun ?? null },
    prv: { side: 'b', input: over.prv === undefined ? 0 : over.prv, mode: { state: 'paused', speed: 0, behindLiveMs: null }, clip: over.prvClip ?? null, setSpeed: 1, playlist: over.prvRun ?? null },
  },
  inPoint: over.inPoint ?? null,
  clipEndAction: over.clipEndAction ?? 'freeze',
  playlist: over.pgmRun ?? over.prvRun ?? null,
})
