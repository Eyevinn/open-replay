import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({})))
vi.mock('../lib/api', () => ({ api }))
import { createStorageConnection, testStorageConnection, updateStorageConnection } from './storage'

const input = { name: 'n', endpoint: 'e:9000', useSsl: true, region: 'r', accessKey: 'a', bucket: 'b', prefix: '' }
beforeEach(() => api.mockClear())

describe('the storage connection calls', () => {
  it('sends the secret key on create', async () => {
    await createStorageConnection({ ...input, secretKey: 's' })
    expect(api).toHaveBeenCalledWith('/storage-connections', { method: 'POST', json: { ...input, secretKey: 's' } })
  })
  it('leaves the secret key out of an edit when it is empty, and sends it when typed', async () => {
    await updateStorageConnection('a/b', { ...input, secretKey: '' })
    expect(api).toHaveBeenLastCalledWith('/storage-connections/a%2Fb', { method: 'PATCH', json: input })
    await updateStorageConnection('x', { ...input, secretKey: 'new' })
    expect(api).toHaveBeenLastCalledWith('/storage-connections/x', { method: 'PATCH', json: { ...input, secretKey: 'new' } })
  })
  it('posts the test to the connection', async () => {
    await testStorageConnection('x')
    expect(api).toHaveBeenCalledWith('/storage-connections/x/test', { method: 'POST' })
  })
})
