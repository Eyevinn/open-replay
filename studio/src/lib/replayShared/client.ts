import { API_URL } from '../api'
import { applyChanges, SharedCommandError, type SharedChange, type SharedState, type SharedView } from './state'

const RECONNECT_MIN_MS = 1000
const RECONNECT_MAX_MS = 10_000
const COMMAND_TIMEOUT_MS = 8000

/** The library's lists, as a change notice names them. */
export type LibraryList = 'marks' | 'clips' | 'playlists' | 'tags'
const LIBRARY_LISTS: LibraryList[] = ['marks', 'clips', 'playlists', 'tags']

/** The socket's address for a replay set: absolute, since the page may be served from the API's own origin. */
export function socketUrl(replayId: string, base: string = window.location.href): string {
  return new URL(`${API_URL}/api/v1/replay-sets/${encodeURIComponent(replayId)}/ws`, base).href.replace(/^http/, 'ws')
}

export interface SharedClientOptions {
  replayId: string
  /** Tests: where the socket is. */
  url?: string
}

type Pending = { resolve: (result: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

/**
 * The client of one replay set's shared socket (ADR-0025): `snapshot` and `change` messages with a `seq` become one state, and live commands go
 * out with a `seq` and a `client_ref` and are answered by an `ack` or an `error`. Follows the shape of `ReplayV3Client`: `subscribe` and `getView`
 * for `useSyncExternalStore`, and it reconnects on its own. It never raises an alarm for a closed socket: `getView().connected` is false and the
 * page falls back to polling and REST (`live.ts`).
 */
export class ReplayStateClient {
  private current: SharedView = { connected: false, state: null }
  private listeners = new Set<() => void>()
  private ws: WebSocket | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private closed = true
  private lastSeq: number | null = null
  private resyncing = false
  /** True from a new connection until its first snapshot: notices sent while there was none are lost. */
  private fresh = false
  private libraryListeners = new Set<(lists: LibraryList[]) => void>()
  private delay = RECONNECT_MIN_MS
  private seq = 0
  private pending = new Map<number, Pending>()
  private readonly session = Math.random().toString(36).slice(2, 7)

  constructor(private readonly opts: SharedClientOptions) {}

  get replayId() {
    return this.opts.replayId
  }

  getView = () => this.current
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  /**
   * Hear which library lists to read again: the ones a `library` notice names, and all of them at the first snapshot of each connection
   * (also the first one, as a change can land between the page's read and the socket opening).
   */
  onLibrary = (l: (lists: LibraryList[]) => void) => {
    this.libraryListeners.add(l)
    return () => void this.libraryListeners.delete(l)
  }
  private reloadLibrary(lists: LibraryList[]) {
    this.libraryListeners.forEach((l) => l(lists))
  }
  private set(view: SharedView) {
    this.current = view
    this.listeners.forEach((l) => l())
  }

  /** True while a command can go over the socket. */
  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  /** Open the connection. Safe to call again after `dispose` (React mounts, unmounts and mounts again in development). */
  start() {
    this.closed = false
    registry.set(this.opts.replayId, this)
    if (!this.ws) this.connect()
  }

  dispose() {
    this.closed = true
    if (registry.get(this.opts.replayId) === this) registry.delete(this.opts.replayId)
    clearTimeout(this.timer)
    const ws = this.ws
    this.ws = null
    ws?.close()
    this.failPending('The connection to the replay was closed.')
    if (this.current.connected) this.set({ ...this.current, connected: false })
  }

  private connect() {
    if (this.closed) return
    try {
      const ws = new WebSocket(this.opts.url ?? socketUrl(this.opts.replayId))
      this.ws = ws
      this.fresh = true
      ws.onmessage = (m) => {
        if (this.ws === ws) this.onMessage(String(m.data))
      }
      ws.onclose = () => {
        if (this.ws === ws) this.lost()
      }
      ws.onerror = () => ws.close()
    } catch {
      this.lost()
    }
  }

  private lost() {
    this.ws = null
    this.lastSeq = null
    this.resyncing = false
    this.failPending('The connection to the replay was lost; the command was not retried.')
    if (this.current.connected) this.set({ ...this.current, connected: false })
    if (this.closed) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.connect(), this.delay)
    this.delay = Math.min(this.delay * 2, RECONNECT_MAX_MS)
  }

  private failPending(message: string) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new SharedCommandError(message, 0, 'connection_closed'))
    }
    this.pending.clear()
  }

  private onMessage(data: string) {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(data) as Record<string, unknown>
    } catch {
      return
    }
    if (msg['type'] === 'snapshot' && typeof msg['seq'] === 'number' && msg['state'] && typeof msg['state'] === 'object') {
      this.lastSeq = msg['seq']
      this.resyncing = false
      this.delay = RECONNECT_MIN_MS
      this.set({ connected: true, state: msg['state'] as SharedState, snapshots: (this.current.snapshots ?? 0) + 1 })
      if (this.fresh) {
        this.fresh = false
        this.reloadLibrary(LIBRARY_LISTS)
      }
      return
    }
    // A notice has no `seq`: it is not part of the state, so it does not count for the gap check.
    if (msg['type'] === 'library' && Array.isArray(msg['lists'])) {
      const lists = LIBRARY_LISTS.filter((l) => (msg['lists'] as unknown[]).includes(l))
      if (lists.length > 0) this.reloadLibrary(lists)
      return
    }
    if (msg['type'] === 'change' && typeof msg['seq'] === 'number' && Array.isArray(msg['changes'])) {
      if (this.lastSeq === null || !this.current.state || this.resyncing) return
      if (msg['seq'] <= this.lastSeq) return // already seen
      if (msg['seq'] !== this.lastSeq + 1) {
        // A message was missed: ask for the whole state and ignore changes until it comes.
        this.resyncing = true
        this.ws?.send(JSON.stringify({ cmd: 'resync' }))
        return
      }
      this.lastSeq = msg['seq']
      this.set({ ...this.current, connected: true, state: applyChanges(this.current.state, msg['changes'] as SharedChange[]) })
      return
    }
    if (msg['type'] === 'ack' || msg['type'] === 'error') {
      const seq = typeof msg['seq'] === 'number' ? msg['seq'] : null
      const p = seq === null ? undefined : this.pending.get(seq)
      if (seq === null || !p) return
      this.pending.delete(seq)
      clearTimeout(p.timer)
      if (msg['type'] === 'ack') p.resolve(msg['result'])
      else {
        const status = typeof msg['status'] === 'number' ? msg['status'] : 0
        p.reject(new SharedCommandError(typeof msg['error'] === 'string' ? msg['error'] : `${status}`, status, typeof msg['code'] === 'string' ? msg['code'] : 'invalid'))
      }
    }
  }

  /**
   * Send a live command (`cut`, `take`, `active_screen`, the transport commands, `cue`) and wait for its answer: the REST route's body, or a
   * `SharedCommandError` with the REST route's status and message. Call it only while `isOpen`; it rejects otherwise.
   */
  command(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new SharedCommandError('The replay socket is not open.', 0, 'connection_closed'))
    const seq = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq)
        reject(new SharedCommandError('The replay did not answer.', 0, 'timeout'))
      }, COMMAND_TIMEOUT_MS)
      this.pending.set(seq, { resolve, reject, timer })
      ws.send(JSON.stringify({ ...args, cmd, seq, client_ref: `${this.session}-${seq}` }))
    })
  }
}

/** The open clients by replay id: what `live.ts` looks up, so that a plain function (`cutToProgram`) can use the socket without a client passed to it. */
const registry = new Map<string, ReplayStateClient>()

/** The client of a replay set that is open now, or null. */
export const openSocketFor = (replayId: string): ReplayStateClient | null => {
  const c = registry.get(replayId)
  return c?.isOpen ? c : null
}
