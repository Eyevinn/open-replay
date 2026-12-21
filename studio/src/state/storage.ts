import { api } from '../lib/api'

/** An S3-compatible bucket Open Replay can write to. The API never returns the secret key: `secretKeySet` says whether one is stored. */
export interface StorageConnection {
  id: string
  name: string
  endpoint: string
  useSsl: boolean
  region: string
  accessKey: string
  secretKeySet: boolean
  bucket: string
  prefix: string
  createdAt: string
}

/** What the form sends. On an edit, `secretKey` is left out when it is empty, so the stored secret stays. */
export interface StorageInput {
  name: string
  endpoint: string
  useSsl: boolean
  region: string
  accessKey: string
  secretKey?: string
  bucket: string
  prefix: string
}

const path = (id: string) => `/storage-connections/${encodeURIComponent(id)}`

export const fetchStorageConnections = async (): Promise<StorageConnection[]> => (await api<{ connections?: StorageConnection[] }>('/storage-connections'))?.connections ?? []
export const createStorageConnection = (input: StorageInput & { secretKey: string }) => api<StorageConnection>('/storage-connections', { method: 'POST', json: input })
export const updateStorageConnection = (id: string, input: StorageInput) => {
  const { secretKey, ...rest } = input
  return api<StorageConnection>(path(id), { method: 'PATCH', json: secretKey ? { ...rest, secretKey } : rest })
}
export const deleteStorageConnection = (id: string) => api<void>(path(id), { method: 'DELETE' })
export const testStorageConnection = (id: string) => api<{ ok: boolean; latencyMs?: number; error?: string }>(`${path(id)}/test`, { method: 'POST' })
