import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_URL } from '../lib/api'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { setSignedOut } from '../lib/signedOut'
import { resetSignInState } from '../lib/signinState'
import { ReplayPage } from './ReplayPage'
import { makeView } from './testView'

// Only `fetch` is stubbed: the page's own background polling goes through `api`, as in the browser.
let status = 200
const reply = async (url: string, _init?: RequestInit) => {
  const body = status !== 200 ? {} : url.endsWith('/tams-connections') ? { connections: [] } : []
  return { type: 'basic', ok: status === 200, status, statusText: '', json: async () => body } as unknown as Response
}
const fetchMock = vi.fn(reply)
const assign = vi.fn()
/** Every call on the replay client other than reading it: a command to Strom. */
const commands: string[] = []
const view = makeView({ connected: true })
const client = new Proxy({ subscribe: () => () => {}, getView: () => view } as Record<string, unknown>, {
  get: (t, p: string) => t[p] ?? (() => void commands.push(p)),
}) as unknown as ReplayV3Client

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

beforeEach(() => {
  vi.useFakeTimers()
  status = 200
  fetchMock.mockReset().mockImplementation(reply)
  assign.mockReset()
  commands.length = 0
  sessionStorage.clear()
  resetSignInState()
  setSignedOut(false)
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('location', { assign, hash: '#/replay/g-1' })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const open = async () => {
  const r = render(<ReplayPage title="G" client={client} />)
  await wait(0)
  return r
}

describe('the replay page when the sign-in has run out (#325)', () => {
  it('notices a 401 from the background polling within 60 s, with nothing done by the operator', async () => {
    await open()
    expect(screen.getByText('Connected')).toBeTruthy()
    status = 401
    await wait(60_000)
    expect(screen.queryByText('Connected')).toBeNull()
    expect(screen.getByText('Sign-in has run out').className).toContain('warn')
    expect(screen.getByRole('alert').textContent).toContain('Your sign-in has run out')
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
  })

  it('goes back to Connected after a successful reply', async () => {
    await open()
    status = 401
    await wait(10_000)
    expect(screen.queryByText('Connected')).toBeNull()
    status = 200
    await wait(10_000)
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
  })

  it.each([500, 0])('keeps saying Connected for a server error or a network fault (%i)', async (failure) => {
    await open()
    if (failure === 0) fetchMock.mockRejectedValue(new TypeError('network'))
    else status = failure
    const before = fetchMock.mock.calls.length
    await wait(60_000)
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before)
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
  })

  it('Sign in again saves the route, goes to the sign-in and sends no command', async () => {
    status = 401
    await open()
    const before = fetchMock.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    expect(assign).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith(`${API_URL}/api/v1/signin`)
    expect(JSON.parse(sessionStorage.getItem('open-replay-signin-state')!)).toMatchObject({ route: '#/replay/g-1' })
    expect(fetchMock.mock.calls.length).toBe(before)
    expect(fetchMock.mock.calls.every((c) => (c[1]?.method ?? 'GET') === 'GET')).toBe(true)
    expect(commands).toEqual([])
  })

  it('shows the message in a popped-out panel too', async () => {
    status = 401
    render(<ReplayPage title="G" client={client} panel="output" />)
    await wait(0)
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
  })
})
