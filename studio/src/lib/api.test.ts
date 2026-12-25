import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, API_URL, ApiError } from './api'
import { isSignedOut, setSignedOut } from './signedOut'

const redirected = () => ({ type: 'opaqueredirect', ok: false, status: 0, statusText: '', json: async () => ({}) }) as unknown as Response

describe('api behind a sign-in gate', () => {
  const assign = vi.fn()
  beforeEach(() => {
    sessionStorage.clear()
    assign.mockReset()
    setSignedOut(false)
    vi.stubGlobal('location', { assign })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('does not follow redirects', async () => {
    const f = vi.fn(async () => ({ type: 'basic', ok: true, status: 200, json: async () => ({ a: 1 }) }) as unknown as Response)
    vi.stubGlobal('fetch', f)
    expect(await api('/x')).toEqual({ a: 1 })
    expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: 'manual' })
  })

  it('sends the whole page through the sign-in address when the gate redirects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => redirected()))
    void api('/x') // waits for the page to leave
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`${API_URL}/api/v1/signin`))
  })

  it('does not loop: a second redirect straight after fails with a message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => redirected()))
    void api('/x')
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1))
    expect(isSignedOut()).toBe(false) // the page is leaving
    await expect(api('/y')).rejects.toMatchObject({ status: 401 })
    expect(isSignedOut()).toBe(true)
    await expect(api('/y')).rejects.toBeInstanceOf(ApiError)
    expect(assign).toHaveBeenCalledTimes(1)
  })
})

describe('signed out (#325)', () => {
  const reply = (status: number, body: unknown = {}) =>
    ({ type: 'basic', ok: status < 300, status, statusText: status === 401 ? 'Unauthorized' : 'Server Error', json: async () => body }) as unknown as Response
  const answer = (...replies: Response[]) => {
    const f = vi.fn()
    for (const r of replies) f.mockResolvedValueOnce(r)
    vi.stubGlobal('fetch', f)
  }
  beforeEach(() => setSignedOut(false))
  afterEach(() => vi.unstubAllGlobals())

  it('is set by a 401 and cleared by the next successful reply', async () => {
    answer(reply(401), reply(200))
    await expect(api('/x')).rejects.toMatchObject({ status: 401, message: '401 Unauthorized' })
    expect(isSignedOut()).toBe(true)
    await api('/x')
    expect(isSignedOut()).toBe(false)
  })

  it('is not set by a server error or a network fault, which read as before', async () => {
    answer(reply(500))
    await expect(api('/x')).rejects.toMatchObject({ status: 500, message: '500 Server Error' })
    expect(isSignedOut()).toBe(false)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(api('/x')).rejects.toThrow('Failed to fetch')
    expect(isSignedOut()).toBe(false)
  })

  it('is left as it was by a server error, a network fault or a time-out', async () => {
    answer(reply(401), reply(500))
    await expect(api('/x')).rejects.toThrow()
    await expect(api('/x')).rejects.toThrow()
    expect(isSignedOut()).toBe(true)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(api('/x')).rejects.toThrow()
    expect(isSignedOut()).toBe(true)
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))))
    await expect(api('/x', { timeoutMs: 1 })).rejects.toMatchObject({ status: 0 })
    expect(isSignedOut()).toBe(true)
  })
})
