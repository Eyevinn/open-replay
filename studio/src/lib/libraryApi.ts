import { type Clip, type Mark, type Playlist, type PlaylistAudioTransition, type PlaylistItem, type PlaylistVideoTransition } from '../model'
import { api, API_URL } from './api'
import { TAI_AHEAD_OF_UTC_MS } from './replayV3/ns'

/**
 * The library on the Open Replay API: marks, clips and playlists.
 *
 * Times are on the group's axis, the same as Strom's replay API. Strom applies each camera's sync
 * offset itself, so nothing here converts them.
 */

interface MarkDoc { id: string; groupId: string; t: string; utcMs?: number; name?: string }
interface ClipDoc { id: string; groupId: string; number: number; name: string; streamId: string; cameraKey?: string; inT: string; outT: string; utcMs?: number; tags?: string[]; speed?: number; createdAt?: string; audio?: boolean; audioChannels?: number[]; thumbs?: Clip['thumbs']; imported?: boolean }
interface PlaylistDoc { id: string; name: string; groupId: string; items: { entryId?: string; enabled?: boolean; clipId: string; streamId?: string; speed?: number; audio?: boolean; audioChannels?: number[]; audioTransition?: PlaylistItem['audioTransition']; videoTransition?: PlaylistItem['videoTransition'] }[]; autoPlay?: boolean; endAction?: Playlist['endAction']; audioTransition?: Playlist['audioTransition']; videoTransition?: Playlist['videoTransition'] }

/** Only used to show a time for an item the API holds no wall clock for. */
const approxUtcMs = (t: string) => Number(BigInt(t) / 1_000_000n) - TAI_AHEAD_OF_UTC_MS

export const libraryId = (kind: 'mark' | 'clip' | 'playlist') => `${kind}:${crypto.randomUUID()}`

const markToApi = (m: Mark): MarkDoc => ({ id: m.id, groupId: m.groupId, t: m.t, utcMs: m.at, ...(m.name ? { name: m.name } : {}) })
const markFromApi = (d: MarkDoc): Mark => ({ id: d.id, groupId: d.groupId, t: d.t, at: d.utcMs ?? approxUtcMs(d.t), ...(d.name ? { name: d.name } : {}) })

/** The server gives a new clip its number, so none is sent. */
const clipToApi = (c: Clip): Omit<ClipDoc, 'number'> => ({
  id: c.id, groupId: c.groupId, name: c.name, streamId: c.streamId, ...(c.cameraKey ? { cameraKey: c.cameraKey } : {}),
  inT: c.inT, outT: c.outT,
  utcMs: c.at, tags: c.tags, audio: c.audio ?? true,
  ...(c.speed !== undefined ? { speed: c.speed } : {}),
  ...(c.audioChannels ? { audioChannels: c.audioChannels } : {}),
})
const clipFromApi = (d: ClipDoc): Clip => {
  const { inT, outT } = d
  return {
    id: d.id, groupId: d.groupId, number: d.number, name: d.name, streamId: d.streamId, ...(d.cameraKey ? { cameraKey: d.cameraKey } : {}),
    inT, outT, at: d.utcMs ?? approxUtcMs(inT),
    durationMs: Number((BigInt(outT) - BigInt(inT)) / 1_000_000n),
    tags: d.tags ?? [],
    speed: d.speed ?? 1,
    audio: d.audio ?? true,
    ...(d.audioChannels ? { audioChannels: d.audioChannels } : {}),
    ...(d.thumbs ? { thumbs: d.thumbs } : {}),
    ...(d.createdAt ? { createdAt: d.createdAt } : {}),
    ...(d.imported ? { imported: true } : {}),
  }
}

/** `entryId` and `enabled` are kept so a save sends them back (the server refuses a save that drops the entry playing). `speed` is left out when the API sent none. */
const itemFromApi = (i: NonNullable<PlaylistDoc['items']>[number]): PlaylistItem => ({
  ...(i.entryId ? { entryId: i.entryId } : {}),
  ...(i.enabled !== undefined ? { enabled: i.enabled } : {}),
  clipId: i.clipId,
  ...(i.streamId ? { streamId: i.streamId } : {}),
  ...(i.speed !== undefined ? { speed: i.speed } : {}),
  // An old entry's `audio: false` is kept as read: the server turns it into an empty list on the next save (ADR-0022).
  ...(i.audioChannels ? { audioChannels: i.audioChannels } : {}),
  ...(i.audio !== undefined ? { audio: i.audio } : {}),
  ...(i.audioTransition ? { audioTransition: i.audioTransition } : {}),
  ...(i.videoTransition ? { videoTransition: i.videoTransition } : {}),
})
const playlistToApi = (p: Playlist): Omit<PlaylistDoc, never> => ({ id: p.id, name: p.name, groupId: p.groupId, items: p.items, ...(p.autoPlay !== undefined ? { autoPlay: p.autoPlay } : {}), ...(p.endAction ? { endAction: p.endAction } : {}) })
const playlistFromApi = (d: PlaylistDoc): Playlist => ({ id: d.id, name: d.name, groupId: d.groupId, items: d.items.map(itemFromApi), autoPlay: d.autoPlay ?? false, endAction: d.endAction ?? 'freeze', ...(d.audioTransition ? { audioTransition: d.audioTransition } : {}), ...(d.videoTransition ? { videoTransition: d.videoTransition } : {}) })

/** An export job as the API reports it. `progress` is 0 to 1. */
export interface ExportJob {
  jobId: string
  /** What it exports: a playlist or one clip (#183). Absent in a reply from an API that only exports playlists. */
  kind?: 'playlist' | 'clip'
  /** The playlist's id, for a playlist export. */
  playlistId?: string
  /** The clip's id, for a clip export. */
  clipId?: string
  /** The camera's label, for a clip export, when the API could read it. */
  camera?: string
  /** The playlist's or the clip's name. */
  name: string
  /** How many enabled entries it plays (1 for a clip). */
  clips: number
  /** `waiting` is queued behind the running job; `starting` and `running` are the one job being made. */
  state: 'waiting' | 'starting' | 'running' | 'uploading' | 'finished' | 'failed'
  progress: number
  totalMs: number
  error?: string
  /** `local` (the browser downloads the file) or the id of the storage connection it is uploaded to (#232). Absent in a reply from an older API: local. */
  destination?: string
  /** An export to a bucket: the connection's name, the bucket and the object key. */
  connectionName?: string
  bucket?: string
  key?: string
  /** A failed upload whose file the API still holds: Retry uploads it again without rendering again. */
  retryable?: boolean
  /** A finished local export whose file the API no longer keeps: it was downloaded, or it expired without a download. */
  fileGone?: 'downloaded' | 'expired'
}
/** A storage connection as the API lists it (no secret key). */
export interface StorageConnection { id: string; name: string; bucket: string; prefix: string }
/** An import job as the API reports it (#238). `progress` is 0 to 1. A finished job has the `clipId` of the clip it made. */
export interface ImportJob {
  jobId: string
  groupId: string
  connectionId: string
  connectionName?: string
  key: string
  fileName: string
  state: 'waiting' | 'downloading' | 'importing' | 'finished' | 'failed'
  progress: number
  error?: string
  streamId?: string
  clipId?: string
}
/** An upload of a local file as the API reports it (#240): `parts` of `totalParts` have arrived, in order. */
export interface LocalUpload { uploadId: string; fileName: string; size: number; partBytes: number; totalParts: number; parts: number; complete: boolean }
export interface StorageObject { key: string; size: number; lastModified: string }
export interface StorageObjects { prefix: string; objects: StorageObject[]; nextToken?: string }
export interface TagDoc { name: string; count: number }
export interface ClipTags { id: string; rev?: string; tags: string[] }
const tagsPath = (groupId: string) => `/groups/${encodeURIComponent(groupId)}/tags`
const tagPath = (groupId: string, name: string) => `${tagsPath(groupId)}/${encodeURIComponent(name)}`

const del = (path: string) => api<null>(path, { method: 'DELETE' })

export const libraryApi = {
  /** Everything the library holds, in the Studio's shapes. */
  async load(): Promise<{ marks: Mark[]; clips: Clip[]; playlists: Playlist[] }> {
    const [marks, clips, playlists] = await Promise.all([
      api<MarkDoc[]>('/marks?limit=1000'),
      api<ClipDoc[]>('/clips?limit=1000'),
      api<PlaylistDoc[]>('/playlists?limit=1000'),
    ])
    return {
      marks: marks.map(markFromApi),
      clips: clips.map(clipFromApi),
      playlists: playlists.map(playlistFromApi),
    }
  },

  createMark: (m: Mark) => api<MarkDoc>('/marks', { method: 'POST', json: markToApi(m) }),
  /** An empty `name` clears the name on the server. */
  renameMark: (id: string, name: string) => api<MarkDoc>(`/marks/${encodeURIComponent(id)}`, { method: 'PATCH', json: { name } }),
  deleteMark: (id: string) => del(`/marks/${encodeURIComponent(id)}`),

  /** Answers with the clip as the server holds it, which has the clip's `number`. */
  createClip: (c: Clip) => api<ClipDoc>('/clips', { method: 'POST', json: clipToApi(c) }),
  patchClip: (id: string, patch: { name?: string; tags?: string[]; inT?: string; outT?: string; streamId?: string; cameraKey?: string; speed?: number; audio?: boolean; audioChannels?: number[] }) =>
    api<ClipDoc>(`/clips/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch }),
  deleteClip: (id: string) => del(`/clips/${encodeURIComponent(id)}`),

  createPlaylist: (p: Playlist) => api<PlaylistDoc>('/playlists', { method: 'POST', json: playlistToApi(p) }),
  patchPlaylist: (id: string, patch: { name?: string; items?: Playlist['items']; autoPlay?: boolean; endAction?: Playlist['endAction']; audioTransition?: PlaylistAudioTransition; videoTransition?: PlaylistVideoTransition }) =>
    api<PlaylistDoc>(`/playlists/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch }),
  deletePlaylist: (id: string) => del(`/playlists/${encodeURIComponent(id)}`),
  /** Whether Strom plays the transitions (#311). */
  audioTransitionSupport: () => api<{ transitions: boolean }>('/settings/audio-transition/support'),
  /** The system's audio transition defaults (#308). A patch changes only the settings it names, and answers with all of them. */
  audioTransitionDefaults: () => api<Required<PlaylistAudioTransition>>('/settings/audio-transition'),
  patchAudioTransitionDefaults: (patch: PlaylistAudioTransition) => api<Required<PlaylistAudioTransition>>('/settings/audio-transition', { method: 'PATCH', json: patch }),
  /** Whether Strom plays the video transitions (#332). */
  videoTransitionSupport: () => api<{ transitions: boolean }>('/settings/video-transition/support'),
  /** The system's video transition defaults (#330), with the same rules as the audio ones. */
  videoTransitionDefaults: () => api<Required<PlaylistVideoTransition>>('/settings/video-transition'),
  patchVideoTransitionDefaults: (patch: PlaylistVideoTransition) => api<Required<PlaylistVideoTransition>>('/settings/video-transition', { method: 'PATCH', json: patch }),
  /** "Save as": the server makes a new playlist in the same group with the same entries (cameras and audio choices too). */
  async copyPlaylist(id: string, name: string): Promise<Playlist> {
    return playlistFromApi(await api<PlaylistDoc>(`/playlists/${encodeURIComponent(id)}/copy`, { method: 'POST', json: { name } }))
  },

  /** Start exporting the playlist as an MP4 (a job on the API: it plays the playlist in a Strom flow of its own, in real time). It waits its turn when another export runs; refused with a message when it is over 10 minutes or the list is full (20). */
  startExport: (playlistId: string, destination?: string) => api<ExportJob>(`/playlists/${encodeURIComponent(playlistId)}/export`, { method: 'POST', ...(destination ? { json: { destination } } : {}) }),
  /** Add the clip to the export queue as an MP4 (#183): its camera, In and Out, saved speed and channels. Same refusals as a playlist's, and 404 for a clip that is gone. */
  startClipExport: (clipId: string, destination?: string) => api<ExportJob>(`/clips/${encodeURIComponent(clipId)}/export`, { method: 'POST', ...(destination ? { json: { destination } } : {}) }),
  /** Upload a failed export's file again, without rendering again (#232). */
  retryExportUpload: (jobId: string) => api<ExportJob>(`/exports/${encodeURIComponent(jobId)}/retry`, { method: 'POST' }),
  /** The buckets an export can go to (Settings, storage connections). */
  async storageConnections(): Promise<StorageConnection[]> {
    const r = await api<{ connections?: StorageConnection[] }>('/storage-connections')
    return Array.isArray(r?.connections) ? r.connections : []
  },
  /** Every export the API tracks, oldest first (waiting, running, finished and failed): the queue after a reload. */
  listExports: () => api<ExportJob[]>('/exports'),
  /** Cancel a waiting or running export, or drop a finished or failed one (its file is deleted). */
  cancelExport: (jobId: string) => del(`/exports/${encodeURIComponent(jobId)}`),
  /** One page of the objects of a storage connection, for choosing a file to import. */
  storageObjects: (id: string, o: { folder?: string; token?: string } = {}) => {
    const q = new URLSearchParams()
    if (o.folder) q.set('folder', o.folder)
    if (o.token) q.set('token', o.token)
    return api<StorageObjects>(`/storage-connections/${encodeURIComponent(id)}/objects${q.size ? `?${q}` : ''}`)
  },
  /** Start importing one object of a storage connection as a clip of the group (#238). One import runs at a time; the others wait. */
  startImport: (groupId: string, connectionId: string, key: string) => api<ImportJob>(`/groups/${encodeURIComponent(groupId)}/imports`, { method: 'POST', json: { connectionId, key } }),
  /** Start an upload of a local file, or continue the unfinished one with the same fingerprint. Refused (413, 507, 503) with a readable message before any part is sent. */
  createUpload: (fileName: string, size: number, fingerprint: string) => api<LocalUpload>('/local-uploads', { method: 'POST', json: { fileName, size, fingerprint } }),
  /** One part of an upload, in order. */
  uploadPart: (uploadId: string, n: number, part: Blob, signal?: AbortSignal) => api<LocalUpload>(`/local-uploads/${encodeURIComponent(uploadId)}/parts/${n}`, { method: 'PUT', body: part, signal }),
  /** Import a finished upload as a clip of the group; the API deletes its copy when the job ends. */
  startLocalImport: (groupId: string, uploadId: string) => api<ImportJob>(`/groups/${encodeURIComponent(groupId)}/imports/local`, { method: 'POST', json: { uploadId } }),
  listImports: (groupId?: string) => api<ImportJob[]>(groupId ? `/imports?groupId=${encodeURIComponent(groupId)}` : '/imports'),
  /** Cancels a waiting or running import: it ends failed ("The import was cancelled."). */
  cancelImport: (jobId: string) => api<ImportJob>(`/imports/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),
  /** Drops a finished or failed import from the list. The clip stays. */
  removeImport: (jobId: string) => del(`/imports/${encodeURIComponent(jobId)}`),
  exportJob: (jobId: string) => api<ExportJob>(`/exports/${encodeURIComponent(jobId)}`),
  /** Where the browser fetches the finished file (the API names it after the playlist). */
  exportFileUrl: (jobId: string) => `${API_URL}/api/v1/exports/${encodeURIComponent(jobId)}/file`,

  // Tags of a group (the server holds the list, and `tags[]` on each clip). Renaming to a name that exists is a 409 here.
  listTags: (groupId: string) => api<TagDoc[]>(`${tagsPath(groupId)}`),
  createTag: (groupId: string, name: string) => api<TagDoc>(tagsPath(groupId), { method: 'POST', json: { name } }),
  renameTag: (groupId: string, from: string, to: string) => api<TagDoc>(tagPath(groupId, from), { method: 'PATCH', json: { name: to } }),
  deleteTag: (groupId: string, name: string) => del(tagPath(groupId, name)),
  /** The clips of a group with the tags the server holds on them (the tag merge needs each clip's revision, so it reads the raw docs). */
  async listClipTags(groupId: string): Promise<ClipTags[]> {
    const docs = await api<{ id: string; rev?: string; tags?: string[] }[]>(`/clips?groupId=${encodeURIComponent(groupId)}&limit=1000`)
    return docs.map((d) => ({ id: d.id, rev: d.rev, tags: d.tags ?? [] }))
  },
  setClipTags: (id: string, tags: string[], rev?: string) =>
    api<unknown>(`/clips/${encodeURIComponent(id)}`, { method: 'PATCH', json: { tags, ...(rev ? { rev } : {}) } }),
}
