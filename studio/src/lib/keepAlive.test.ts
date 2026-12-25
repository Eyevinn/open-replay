import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_URL } from './api'
import { KEEP_ALIVE_MS, startKeepAlive } from './keepAlive'
import { isSignedOut, setSignedOut } from './signedOut'
import { resetSignInState } from './signinState'

const ok = (body: unknown) => ({ type: 'basic', ok: true, status: 200, json: async () => body }) as unknown as Response
const redirected = () => ({ type: 'opaqueredirect', ok: false, status: 0, statusText: '', json: async () => ({}) }) as unknown as Response

let visibility: DocumentVisibilityState = 'visible'
const assign = vi.fn()
let fetchMock: ReturnType<typeof vi.fn>
const stop: (() => void)[] = []
const start = () => {
  const off = startKeepAlive()
  stop.push(off)
  return off
}
const tabVisible = (v: DocumentVisibilityState) => {
  visibility = v
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  resetSignInState()
  setSignedOut(false)
  assign.mockReset()
  visibility = 'visible'
  vi.stubGlobal('location', { assign, hash: '#/replay/g-1' })
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  fetchMock = vi.fn(async () => ok({ renewed: true }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  stop.splice(0).forEach((f) => f())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const unauthorized = () => ({ type: 'basic', ok: false, status: 401, statusText: 'Unauthorized', json: async () => ({}) }) as unknown as Response
const serverError = () => ({ type: 'basic', ok: false, status: 500, statusText: 'Internal Server Error', json: async () => ({}) }) as unknown as Response

const urls = () => fetchMock.mock.calls.map((c) => `${(c[1] as { method?: string }).method ?? 'GET'} ${c[0]}`)

describe('keep-alive', () => {
  it('sends one GET /api/v1/reauth, not following redirects, as soon as it starts', () => {
    start()
    expect(urls()).toEqual([`GET ${API_URL}/api/v1/reauth`])
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' })
  })

  it('then sends one every 45 minutes', async () => {
    start()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS - 1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS - 1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(urls()).toEqual(Array(3).fill(`GET ${API_URL}/api/v1/reauth`))
  })

  it('sends one when the tab becomes visible only once 45 minutes have passed since the last call', async () => {
    start()
    tabVisible('visible') // just started: nothing is due
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS - 1000)
    tabVisible('hidden')
    tabVisible('visible') // not yet due
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 3 * 3_600_000) // the computer slept
    tabVisible('hidden')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    tabVisible('visible')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    tabVisible('visible') // again straight after: not again
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['{ renewed: false }', async () => ok({ renewed: false })],
    ['a network error', async () => { throw new TypeError('network') }],
    ['a 500', async () => serverError()],
  ])('changes nothing on screen for %s on the call at start', async (_name, answer) => {
    fetchMock.mockImplementationOnce(answer)
    start()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(isSignedOut()).toBe(false)
    expect(assign).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(0)
  })

  it('a redirect on the call at start saves the route and sends the page through the sign-in, once per minute', async () => {
    fetchMock.mockResolvedValue(redirected())
    start()
    await vi.advanceTimersByTimeAsync(0)
    expect(assign).toHaveBeenCalledWith(`${API_URL}/api/v1/signin`)
    expect(JSON.parse(sessionStorage.getItem('open-replay-signin-state')!)).toMatchObject({ route: '#/replay/g-1' })
    // the loop guard: a second redirect inside the window does not go again
    vi.setSystemTime(Date.now() + KEEP_ALIVE_MS)
    sessionStorage.setItem('open-replay-signin', String(Date.now() - 1000))
    tabVisible('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(assign).toHaveBeenCalledTimes(1)
  })

  it('a 401 on the call at start marks the Studio as signed out, and does not send the page away', async () => {
    fetchMock.mockResolvedValue(unauthorized())
    start()
    await vi.advanceTimersByTimeAsync(0)
    expect(isSignedOut()).toBe(true)
    expect(assign).not.toHaveBeenCalled()
  })

  it('removes its timer and listener when stopped', async () => {
    const off = start()
    off()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS * 2)
    vi.setSystemTime(Date.now() + 3_600_000)
    tabVisible('visible')
    expect(fetchMock).toHaveBeenCalledTimes(1) // the one at start
  })

  it('sends only the reauth read: no take, play, pause, stop, seek, speed or playlist request', async () => {
    start()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS)
    tabVisible('visible')
    expect(urls()).toEqual(Array(2).fill(`GET ${API_URL}/api/v1/reauth`))
  })
})
