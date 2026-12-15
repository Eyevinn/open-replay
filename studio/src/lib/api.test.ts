import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, API_URL, ApiError } from './api'

const redirected = () => ({ type: 'opaqueredirect', ok: false, status: 0, statusText: '', json: async () => ({}) }) as unknown as Response

describe('api behind a sign-in gate', () => {
  const assign = vi.fn()
  beforeEach(() => {
    sessionStorage.clear()
    assign.mockReset()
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
    await expect(api('/y')).rejects.toMatchObject({ status: 401 })
    await expect(api('/y')).rejects.toBeInstanceOf(ApiError)
    expect(assign).toHaveBeenCalledTimes(1)
  })
})
