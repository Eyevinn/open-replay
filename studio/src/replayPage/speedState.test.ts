import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplayStateClient } from '../lib/replayShared/client'
import { FakeWebSocket, installFakeSocket, sharedState } from '../lib/replayShared/fakeSocket'
import { useSharedView } from '../lib/replayShared/useReplayShared'
import { setSetSpeed } from '../lib/replaySetsApi'
import { useSetSpeeds } from './speedState'

describe('the set speeds follow their group on a Take', () => {
  it('PGM\'s speed goes to PRV and PRV\'s to PGM when the group on air changes', () => {
    const { result, rerender } = renderHook(({ onAir }: { onAir: 'a' | 'b' }) => useSetSpeeds({ pgm: false, prv: false }, onAir), { initialProps: { onAir: 'a' } })
    act(() => result.current.pgm.setSpeed(0.5))
    act(() => result.current.prv.setSpeed(-1))
    rerender({ onAir: 'b' })
    expect(result.current.pgm.speed).toBe(-1)
    expect(result.current.prv.speed).toBe(0.5)
    act(() => result.current.pgm.setSpeed(2)) // sets the group now on PGM
    rerender({ onAir: 'a' })
    expect(result.current.prv.speed).toBe(2)
    expect(result.current.pgm.speed).toBe(0.5)
  })
  it('a group that reaches live goes back to 1, wherever it is shown', () => {
    const { result, rerender } = renderHook(({ pgm, prv, onAir }: { pgm: boolean; prv: boolean; onAir: 'a' | 'b' }) => useSetSpeeds({ pgm, prv }, onAir), { initialProps: { pgm: false, prv: false, onAir: 'a' as 'a' | 'b' } })
    act(() => result.current.prv.setSpeed(0.25))
    rerender({ pgm: false, prv: false, onAir: 'b' }) // group b is PGM's now, with 0.25
    expect(result.current.pgm.speed).toBe(0.25)
    rerender({ pgm: true, prv: false, onAir: 'b' }) // its player reaches live
    expect(result.current.pgm.speed).toBe(1)
  })
})

describe('the set speeds shared by the replay', () => {
  const clients: ReplayStateClient[] = []
  beforeEach(installFakeSocket)
  afterEach(() => {
    cleanup()
    clients.splice(0).forEach((c) => c.dispose())
    vi.unstubAllGlobals()
  })

  /** One browser: its own socket client, and the hook as the running replay wires it. */
  function browser(live = { pgm: false, prv: false }) {
    const client = new ReplayStateClient({ replayId: 'g1' })
    clients.push(client)
    client.start()
    const socket = FakeWebSocket.last()
    const hook = renderHook(
      (p: { live: { pgm: boolean; prv: boolean } }) => {
        const view = useSharedView(client)
        const state = view.connected ? view.state : null
        return useSetSpeeds(p.live, 'a', {
          values: state ? { a: state.screens.pgm.setSpeed, b: state.screens.prv.setSpeed } : null,
          set: (g, speed) => setSetSpeed('g1', g === 'a' ? 'pgm' : 'prv', speed),
        })
      },
      { initialProps: { live } },
    )
    act(() => {
      socket.open()
      socket.receive({ type: 'snapshot', seq: 1, state: sharedState() })
    })
    return { socket, hook }
  }
  const change = (path: string, value: number, seq: number) => ({ type: 'change', seq, changes: [{ path, value }] })

  it('moving the dial in one moves it in the other, on the same screen', () => {
    const a = browser()
    const b = browser()
    // `setSetSpeed` uses the socket last opened for the replay, here b's.
    act(() => b.hook.result.current.prv.setSpeed(0.5))
    expect(b.hook.result.current.prv.speed).toBe(0.5) // at once, before the answer
    expect(b.socket.sent).toMatchObject([{ cmd: 'set_speed', screen: 'prv', speed: 0.5 }])
    act(() => a.socket.receive(change('screens.prv.setSpeed', 0.5, 2)))
    expect(a.hook.result.current.prv.speed).toBe(0.5)
    expect(a.hook.result.current.pgm.speed).toBe(1)
  })

  it('leaves going back to 1 to the backend while the socket is up, and keeps its own rule once it is down', () => {
    const a = browser()
    act(() => a.socket.receive(change('screens.pgm.setSpeed', 0.25, 2)))
    a.hook.rerender({ live: { pgm: true, prv: false } })
    expect(a.hook.result.current.pgm.speed).toBe(0.25)
    act(() => a.socket.drop())
    expect(a.hook.result.current.pgm.speed).toBe(0.25)
    a.hook.rerender({ live: { pgm: false, prv: false } })
    a.hook.rerender({ live: { pgm: true, prv: false } })
    expect(a.hook.result.current.pgm.speed).toBe(1)
  })
})
