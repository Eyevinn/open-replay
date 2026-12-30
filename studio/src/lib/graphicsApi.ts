import type { DskLayer, Graphic } from '../model'
import { api } from './api'
import { overSocket } from './replayShared/live'

// The graphics list of the Open Replay API, and the on / off of a running replay's two layers.

export const graphicsApi = {
  list: () => api<Graphic[]>('/graphics'),
  create: (name: string, address: string) => api<Graphic>('/graphics', { method: 'POST', json: { name, address } }),
  update: (id: string, patch: { name?: string; address?: string }) => api<Graphic>(`/graphics/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch }),
  remove: (id: string) => api<void>(`/graphics/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

/** Show or hide a layer. Over the replay's socket while it is open, else over REST (`PUT /replay-sets/:id/dsk`). */
export const setDsk = (setId: string, layer: DskLayer, enabled: boolean) =>
  overSocket<unknown>(setId, 'dsk', { layer, enabled }) ?? api<unknown>(`/replay-sets/${encodeURIComponent(setId)}/dsk`, { method: 'PUT', json: { layer, enabled } })
