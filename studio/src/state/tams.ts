import type { Stream } from '../model'
import { api } from '../lib/api'

/** A TAMS store Open Replay can read (ADR-0009). The Default comes from the backend's environment and is read-only. */
export interface Connection {
  id: string
  name: string
  gatewayUrl: string
  oscServiceId: string
  readOnly: boolean
  createdAt: string | null
}

export const DEFAULT_CONNECTION = 'default'

/** Every stream of a store that has recordings. Throws, with the reason, when the store cannot be read. Without a connection: the Default one. */
export const fetchStreams = (connectionId?: string): Promise<Stream[]> =>
  api<Stream[]>(connectionId && connectionId !== DEFAULT_CONNECTION ? `/streams?connection=${encodeURIComponent(connectionId)}` : '/streams')

/** Names one audio track of a camera; an empty name clears it. */
export const saveChannelName = (streamId: string, index: number, name: string) =>
  api<void>(`/streams/${encodeURIComponent(streamId)}/channels/${index}`, { method: 'PUT', json: { name }, timeoutMs: 10_000 })

export const fetchConnections = async (): Promise<Connection[]> => (await api<{ connections?: Connection[] }>('/tams-connections'))?.connections ?? []
export const createConnection = (name: string, gatewayUrl: string) => api<Connection>('/tams-connections', { method: 'POST', json: { name, gatewayUrl } })
export const renameConnection = (id: string, name: string) => api<Connection>(`/tams-connections/${encodeURIComponent(id)}`, { method: 'PATCH', json: { name } })
export const deleteConnection = (id: string) => api<void>(`/tams-connections/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const testConnection = (id: string) => api<{ ok: boolean; latencyMs?: number; error?: string }>(`/tams-connections/${encodeURIComponent(id)}/test`, { method: 'POST' })
