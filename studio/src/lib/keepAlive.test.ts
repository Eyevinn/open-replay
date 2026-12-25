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

const urls = () => fetchMock.mock.calls.map((c) => `${(c[1] as { method?: string }).method ?? 'GET'} ${c[0]}`)

describe('keep-alive', () => {
  it('sends GET /api/v1/reauth, not following redirects, every 45 minutes', async () => {
    start()
    expect(fetchMock).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS - 1)
    expect(fetchMock).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(urls()).toEqual([`GET ${API_URL}/api/v1/reauth`])
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' })
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('sends one when the tab becomes visible, at most once per interval', async () => {
    start()
    tabVisible('visible') // just started: nothing is due
    expect(fetchMock).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS - 1000)
    tabVisible('hidden')
    expect(fetchMock).not.toHaveBeenCalled()
    tabVisible('visible') // not yet due
    expect(fetchMock).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + 3 * 3_600_000) // the computer slept
    tabVisible('visible')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    tabVisible('visible') // again straight after: not again
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('changes nothing on screen for { renewed: false } or a network error', async () => {
    fetchMock.mockResolvedValueOnce(ok({ renewed: false }))
    start()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS)
    fetchMock.mockRejectedValueOnce(new TypeError('network'))
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS)
    fetchMock.mockResolvedValueOnce(ok({ error: 'down' }))
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(assign).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(0)
  })

  it('a redirect answer saves the route and sends the page through the sign-in, once per minute', async () => {
    fetchMock.mockResolvedValue(redirected())
    start()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS)
    expect(assign).toHaveBeenCalledWith(`${API_URL}/api/v1/signin`)
    expect(JSON.parse(sessionStorage.getItem('open-replay-signin-state')!)).toMatchObject({ route: '#/replay/g-1' })
    // the loop guard: a second redirect inside the window does not go again
    tabVisible('visible')
    vi.setSystemTime(Date.now() + KEEP_ALIVE_MS)
    sessionStorage.setItem('open-replay-signin', String(Date.now() - 1000))
    tabVisible('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(assign).toHaveBeenCalledTimes(1)
  })

  it('a 401 answer marks the Studio as signed out, and does not send the page away', async () => {
    fetchMock.mockResolvedValue({ type: 'basic', ok: false, status: 401, statusText: 'Unauthorized', json: async () => ({}) } as unknown as Response)
    start()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS)
    expect(isSignedOut()).toBe(true)
    expect(assign).not.toHaveBeenCalled()
  })

  it('removes its timer and listener when stopped', async () => {
    const off = start()
    off()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS * 2)
    vi.setSystemTime(Date.now() + 3_600_000)
    tabVisible('visible')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends only the reauth read: no take, play, pause, stop, seek or speed', async () => {
    fetchMock.mockResolvedValue(redirected())
    start()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS)
    expect(urls()).toEqual([`GET ${API_URL}/api/v1/reauth`])
    expect(fetchMock.mock.calls.every((c) => !/take|play|pause|stop|seek|speed/.test(String(c[0])))).toBe(true)
  })
})
