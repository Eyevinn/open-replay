import { useSyncExternalStore } from 'react'
import { type AudioTransition, type CameraEdit, type Clip, type Mark, type Output, type Playlist, type PlaylistAudioTransition, type PlaylistVideoTransition, type ReplaySet, type Selector, type Settings, type Stream, type UserData, type VideoTransition } from '../model'
import { createConnection, deleteConnection, fetchConnections, fetchStreams, renameConnection, testConnection, type Connection } from './tams'
import { libraryApi, libraryId } from '../lib/libraryApi'
import { setChosenLiveMargin } from '../lib/liveMargin'
import { replaySetsApi } from '../lib/replaySetsApi'
import { addMs } from '../lib/replayV3/ns'
import { channelsPlayed, nextPlaylistName, playsNone } from '../replayPage/playlistTabLogic'

/** v2: the earlier prototype kept demo groups under v1, which point at streams that do not exist. */
const KEY = 'open-replay-studio.v2'

export const DEFAULT_MARK_TAGS = ['Tag 1', 'Tag 2', 'Tag 3']

/** The first playlist of a new replay. A replay with no playlist at all gets the same name (usePlaylistCtl). */
export const FIRST_PLAYLIST = nextPlaylistName([])

/** Ready to choose from when starting a replay: the two replay slots of the local Open Live production. */
export const DEFAULT_OUTPUTS: Output[] = [
  { id: 'out-1', name: 'Open Live replay 1', uri: 'srt://127.0.0.1:5030?mode=caller' },
  { id: 'out-2', name: 'Open Live replay 2', uri: 'srt://127.0.0.1:5031?mode=caller' },
]

function emptyUserData(): UserData {
  return { marks: [], clips: [], playlists: [], outputs: DEFAULT_OUTPUTS, settings: { markTags: DEFAULT_MARK_TAGS } }
}

function load(): UserData {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const saved = JSON.parse(raw) as UserData & { channels?: { id: string; name: string; outputUri: string }[]; groups?: unknown }
      // An earlier version kept these as channels that also held a group.
      if (!saved.outputs) saved.outputs = DEFAULT_OUTPUTS
      delete saved.channels
      // Groups used to be kept here, with stream ids that went stale (ADR-0006). Replay sets live on the API now, and the old groups are dropped.
      delete saved.groups
      // The Open Live link setting is gone from Settings; drop what an earlier version saved.
      if (saved.settings) delete (saved.settings as { openLive?: unknown }).openLive
      // Marks, clips and playlists used to live here; they live on the API now, and the old ones are dropped.
      return { ...saved, marks: [], clips: [], playlists: [] }
    }
  } catch {
    // No storage, or a damaged value: start empty.
  }
  return emptyUserData()
}

let data: UserData = load()
const listeners = new Set<() => void>()

/** What the store (TAMS) holds, as last read. */
export type StoreState = { status: 'loading' | 'ok' | 'error'; streams: Stream[]; error: string; updatedAt: number | null }
let store: StoreState = { status: 'loading', streams: [], error: '', updatedAt: null }

// ---- TAMS connections (ADR-0009): which store the Streams page shows, and the replays made from it use ----
const CONNECTION_KEY = 'open-replay-studio.connection'
let connections: Connection[] = []
let connectionId = (() => {
  try {
    return localStorage.getItem(CONNECTION_KEY) ?? ''
  } catch {
    return ''
  }
})()
/** Counts the changes of the chosen store, so a read that began before a change is ignored when it ends. */
let streamsGen = 0

/** Whether marks, clips and playlists have been read from the API, and what went wrong if not. */
export type LibraryState = { status: 'loading' | 'ok' | 'error'; error: string }
let library: LibraryState = { status: 'loading', error: '' }

/** The replay sets, read from the API (ADR-0006), and what went wrong if they could not be. */
export type SetsState = { status: 'loading' | 'ok' | 'error'; error: string }
let sets: ReplaySet[] = []
let setsState: SetsState = { status: 'loading', error: '' }

/** What components see: the user's data, the store and the library state together, so any of them changing re-renders. */
/**
 * Whether the director has the replay on air (#11). Nothing reports it yet: it stays off, has no control in the UI and is
 * not kept. A future tally source sets it through `actions.setTally`; tests flip it the same way.
 */
let tally = false

type Snapshot = UserData & { store: StoreState; library: LibraryState; tally: boolean; sets: ReplaySet[]; setsState: SetsState; connections: Connection[]; connectionId: string }
let snapshot: Snapshot = { ...data, store, library, tally, sets, setsState, connections, connectionId }
setChosenLiveMargin(data.settings?.liveMarginMs)
const publish = () => {
  snapshot = { ...data, store, library, tally, sets, setsState, connections, connectionId }
  setChosenLiveMargin(data.settings?.liveMarginMs)
  listeners.forEach((l) => l())
}

function set(next: UserData) {
  data = next
  try {
    // Marks, clips, playlists and replay sets belong to the API; only outputs and settings are kept here.
    localStorage.setItem(KEY, JSON.stringify({ ...data, marks: [], clips: [], playlists: [] }))
  } catch {
    // The studio still works without storage; the changes just do not survive a reload.
  }
  publish()
}

const update = (fn: (d: UserData) => UserData) => set(fn(data))

// ---- The library: marks, clips and playlists live on the API ----
//
// Changes show at once and are sent in the order they were made (a playlist can only name a clip
// that already exists). If one is refused, the screen is put back to what the API holds and says why.

let queue: Promise<unknown> = Promise.resolve()
let pending = 0
let needsReload = false
/** Why the last change was refused. It stays until a later change is accepted, so putting the screen back does not hide it. */
let writeError = ''

/** A change that was on its way is done. When it was the last one, a read that had to wait is made. */
function release() {
  pending--
  if (pending === 0 && needsReload) {
    needsReload = false
    void loadLibrary()
  }
}

/** Resolves to whether the change was accepted. The screen is put back by a reload when it was not. */
function write(op: () => Promise<unknown>): Promise<boolean> {
  pending++
  const done = queue
    .then(async () => {
      await op()
      writeError = ''
      return true
    })
    .catch((err) => {
      needsReload = true
      writeError = `A change was not saved: ${err instanceof Error ? err.message : String(err)}`
      library = { ...library, status: 'error', error: writeError }
      publish()
      return false
    })
  queue = done.finally(release)
  return done
}

/** The name a clip shows until the server has given it a number; the saved name is `Clip N`. */
export const PENDING_CLIP_NAME = 'Clip'

/**
 * Create a clip on the API and take the number the server gave it. A clip left with the placeholder name is named
 * `Clip N` from that number (the server only stores the name it is sent). Answers with the clip as saved.
 */
async function createClipOnServer(clip: Clip): Promise<Clip> {
  const doc = await libraryApi.createClip(clip)
  if (typeof doc?.number !== 'number') return clip
  const number = doc.number
  const name = clip.name === PENDING_CLIP_NAME ? `Clip ${number}` : clip.name
  const createdAt = typeof doc.createdAt === 'string' ? doc.createdAt : clip.createdAt
  const saved = { ...clip, number, name, ...(createdAt ? { createdAt } : {}) }
  update((d) => ({ ...d, clips: d.clips.map((c) => (c.id === clip.id ? { ...c, number, name, ...(createdAt ? { createdAt } : {}) } : c)) }))
  if (name !== clip.name) await libraryApi.patchClip(clip.id, { name })
  return saved
}

/** Reads are numbered, so that one that answers late does not put an older list over a newer one. */
let reads = 0
let applied = 0

/** Read the library from the API. While changes or a Save as are on their way it is read once the last is done, so it cannot undo them. */
export async function loadLibrary() {
  if (pending > 0) {
    needsReload = true
    return
  }
  const read = ++reads
  try {
    const lib = await libraryApi.load()
    if (pending > 0) {
      needsReload = true
      return
    }
    if (read < applied) return
    applied = read
    data = { ...data, ...lib }
    library = { status: 'ok', error: writeError }
  } catch (err) {
    library = { ...library, status: 'error', error: err instanceof Error ? err.message : String(err) }
  }
  publish()
}

/** Read the replay sets from the API. */
export async function loadSets() {
  try {
    sets = await replaySetsApi.list()
    setsState = { status: 'ok', error: '' }
  } catch (err) {
    setsState = { ...setsState, status: 'error', error: err instanceof Error ? err.message : String(err) }
  }
  publish()
}

let timer: ReturnType<typeof setInterval> | undefined
let libraryTimer: ReturnType<typeof setInterval> | undefined
let reading = false
const REFRESH_MS = 5_000
const LIBRARY_REFRESH_MS = 10_000

/** Read the store now. Keeps the last streams when a read fails, and says so. */
export async function refreshStreams() {
  if (reading) return
  reading = true
  const gen = streamsGen
  try {
    const streams = await fetchStreams(connectionId)
    if (gen === streamsGen) store = { status: 'ok', streams, error: '', updatedAt: Date.now() }
  } catch (err) {
    if (gen === streamsGen) store = { ...store, status: 'error', error: err instanceof Error ? err.message : String(err) }
  } finally {
    reading = false
  }
  publish()
  // The store was changed while this one was being read: read the chosen one now.
  if (gen !== streamsGen) void refreshStreams()
}

/** Read the list of stores. A chosen store that is gone (deleted elsewhere) is dropped for the first one. */
export async function loadConnections() {
  try {
    connections = await fetchConnections()
  } catch {
    return // the list stays as it was; the stream read says what is wrong
  }
  if (connections.length > 0 && !connections.some((c) => c.id === connectionId)) {
    connectionId = connections[0]!.id
    streamsGen++
    store = { status: 'loading', streams: [], error: '', updatedAt: null }
    void refreshStreams()
  }
  publish()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  if (listeners.size === 1) {
    void loadConnections()
    void refreshStreams()
    timer = setInterval(() => void refreshStreams(), REFRESH_MS)
    void loadLibrary()
    void loadSets()
    libraryTimer = setInterval(() => {
      void loadLibrary()
      void loadSets()
    }, LIBRARY_REFRESH_MS)
  }
  return () => {
    listeners.delete(l)
    if (listeners.size === 0) {
      clearInterval(timer)
      clearInterval(libraryTimer)
    }
  }
}

/** The user's data, and `store`: what the TAMS store holds. Re-renders when either changes. */
export const useData = (): Snapshot => useSyncExternalStore(subscribe, () => snapshot)

/** What the store holds, as last read. */
export const getStreams = (): Stream[] => store.streams
export const streamById = (id: string): Stream | undefined => store.streams.find((s) => s.id === id)

export const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`

export const isLive = (s: Stream) => s.endedAt === null

/**
 * The server gives a new entry its `entryId` in the answer. Take it, so the next save sends it back: an entry that goes out without its
 * id gets a new one, and a run that is playing the entry would then refuse the save (ADR-0016). Entries are matched by the objects sent.
 */
function adoptEntryIds(playlistId: string, sent: Playlist['items'], answered: { entryId?: string }[] | undefined) {
  if (!answered || answered.length !== sent.length) return
  const ids = new Map<Playlist['items'][number], string>()
  sent.forEach((it, i) => { const id = answered[i]?.entryId; if (!it.entryId && id) ids.set(it, id) })
  if (ids.size === 0) return
  update((d) => ({ ...d, playlists: d.playlists.map((p) => (p.id === playlistId ? { ...p, items: p.items.map((it) => (ids.has(it) ? { ...it, entryId: ids.get(it)! } : it)) } : p)) }))
}

/**
 * Change a playlist's items here and on the API. The promise settles when the write does (rejects when the API
 * refused); it resolves at once when nothing changes. Callers that don't care may ignore it.
 */
function editItems(playlistId: string, fn: (items: Playlist['items']) => Playlist['items']): Promise<void> {
  const cur = data.playlists.find((p) => p.id === playlistId)
  if (!cur) return Promise.resolve()
  const items = fn(cur.items)
  if (items === cur.items) return Promise.resolve()
  update((d) => ({ ...d, playlists: d.playlists.map((p) => (p.id === playlistId ? { ...p, items } : p)) }))
  const done = new Promise<void>((resolve, reject) => {
    write(async () => {
      try {
        const saved = await libraryApi.patchPlaylist(playlistId, { items })
        adoptEntryIds(playlistId, items, saved?.items)
        resolve()
      } catch (e) {
        reject(e)
        throw e
      }
    })
  })
  done.catch(() => {}) // a caller that ignores the promise must not raise an unhandled rejection
  return done
}

/** The items with one override of `field` (all of them without `key`) removed from the entries at `indexes`; the same array when none had it. */
function withoutOverrides(items: Playlist['items'], field: 'audioTransition' | 'videoTransition', indexes: number[], key?: string): Playlist['items'] {
  let changed = false
  const next = items.map((it, i) => {
    const own = it[field]
    if (!indexes.includes(i) || !own || (key && !(key in own))) return it
    changed = true
    const { [field]: _all, ...rest } = it
    const left: Record<string, unknown> = { ...own }
    if (key) delete left[key]
    return key && Object.keys(left).length ? { ...rest, [field]: left } : rest
  })
  return changed ? next : items
}

/** Fire and forget: failures are logged and never block creating the set. One at a time, the server keeps the list in one document. */
async function seedTags(groupId: string, names: string[]) {
  for (const name of names) {
    try {
      await libraryApi.createTag(groupId, name)
    } catch (err) {
      console.warn(`could not add the tag "${name}" to the new replay`, err)
    }
  }
}

/** The camera key of each camera of a running replay, by group and flow id, so a clip saved on a camera remembers its key (ADR-0006). Not shown anywhere, so it does not publish. */
const cameraKeys = new Map<string, Map<string, string>>()

/** Put a new clip into the data at once and send it; `saved` settles when the server has answered (named `Clip N` from its number). */
function insertClip(clip: Pick<Clip, 'groupId' | 'streamId' | 'inT' | 'outT' | 'at' | 'durationMs'> & Pick<Partial<Clip>, 'cameraKey' | 'tags'>): { clip: Clip; saved: Promise<Clip> } {
  const cameraKey = clip.cameraKey ?? cameraKeys.get(clip.groupId)?.get(clip.streamId)
  const full: Clip = { ...clip, ...(cameraKey ? { cameraKey } : {}), id: libraryId('clip'), number: 0, name: PENDING_CLIP_NAME, tags: clip.tags ?? [], createdAt: new Date().toISOString() }
  update((d) => ({ ...d, clips: [...d.clips, full] }))
  const saved = new Promise<Clip>((resolve, reject) => {
    write(async () => {
      try {
        resolve(await createClipOnServer(full))
      } catch (e) {
        reject(e)
        throw e
      }
    })
  })
  saved.catch(() => {}) // a caller that ignores the promise must not raise an unhandled rejection
  return { clip: full, saved }
}

export const actions = {
  /** Show another TAMS store: the Streams page and the replays made from it use it from now on. */
  selectConnection(id: string) {
    if (id === connectionId) return
    connectionId = id
    try {
      localStorage.setItem(CONNECTION_KEY, id)
    } catch {
      // The choice just does not survive a reload.
    }
    streamsGen++
    store = { status: 'loading', streams: [], error: '', updatedAt: null }
    publish()
    void refreshStreams()
  },
  async addConnection(name: string, gatewayUrl: string): Promise<Connection> {
    const made = await createConnection(name, gatewayUrl)
    await loadConnections()
    return made
  },
  async renameConnection(id: string, name: string) {
    await renameConnection(id, name)
    await loadConnections()
  },
  async removeConnection(id: string) {
    await deleteConnection(id)
    await loadConnections()
  },
  testConnection,
  /** The running replay's cameras: set by the replay page, read when a clip is saved. */
  setCameras(groupId: string, cameras: { flowId: string | null; key: string | null }[]) {
    cameraKeys.set(groupId, new Map(cameras.flatMap((c) => (c.flowId && c.key ? [[c.flowId, c.key] as const] : []))))
  },
  /**
   * Make a replay set on the API (ADR-0006) and answer its id, which is the replay's group id. A new set gets a playlist
   * (#10) and the Settings' mark tags, as a new group did. Rejects when the API refused.
   */
  async createSet(name: string, selector: Selector, saved = true, onConnection?: string, outputUri?: string, graphics?: { dsk1?: string; dsk2?: string }): Promise<string> {
    const created = await replaySetsApi.create(name, selector, saved, onConnection, outputUri, graphics)
    sets = [created, ...sets.filter((x) => x.id !== created.id)]
    publish()
    actions.createPlaylist(FIRST_PLAYLIST, created.id, { autoPlay: true }) // a replay always has at least one playlist (#10)
    void seedTags(created.id, data.settings.markTags) // a new replay's tag list starts as Settings' mark tags; the server does not seed
    return created.id
  },
  /** Rename a set. Rejects when the API refused. */
  async renameSet(id: string, name: string): Promise<void> {
    const saved = await replaySetsApi.patch(id, { name })
    sets = sets.map((x) => (x.id === id ? saved : x))
    publish()
  },
  /** Change a set's name, how it finds its cameras or its output (`null` removes it). Rejects when the API refused. */
  async updateSet(id: string, patch: { name?: string; selector?: Selector; outputUri?: string | null; dsk1?: string | null; dsk2?: string | null }): Promise<void> {
    const saved = await replaySetsApi.patch(id, patch)
    sets = sets.map((x) => (x.id === id ? saved : x))
    publish()
  },
  /** Edit one camera of a set: its label or its offset, by camera key. Rejects when the API refused. */
  async editCamera(id: string, key: string, edit: CameraEdit): Promise<void> {
    const cur = sets.find((x) => x.id === id)
    if (!cur) return
    const saved = await replaySetsApi.patch(id, { cameras: { ...cur.cameras, [key]: { ...cur.cameras[key], ...edit } } })
    sets = sets.map((x) => (x.id === id ? saved : x))
    publish()
  },
  /** Delete a set, and the marks and clips that belong to it. The recordings stay. The API stops a running replay first; when that fails nothing is deleted and this throws. */
  async deleteSet(id: string): Promise<void> {
    await replaySetsApi.remove(id)
    const gone = [...data.marks.filter((m) => m.groupId === id).map((m) => () => libraryApi.deleteMark(m.id)), ...data.clips.filter((c) => c.groupId === id).map((c) => () => libraryApi.deleteClip(c.id))]
    sets = sets.filter((x) => x.id !== id)
    update((d) => ({ ...d, marks: d.marks.filter((m) => m.groupId !== id), clips: d.clips.filter((c) => c.groupId !== id) }))
    for (const op of gone) write(op)
  },

  deleteClip(clipId: string) {
    update((d) => ({
      ...d,
      clips: d.clips.filter((c) => c.id !== clipId),
      playlists: d.playlists.map((p) => ({ ...p, items: p.items.filter((i) => i.clipId !== clipId) })),
    }))
    write(() => libraryApi.deleteClip(clipId)) // the API also takes it out of the playlists
  },
  addMark(mark: Omit<Mark, 'id'>): string {
    const full: Mark = { ...mark, id: libraryId('mark') }
    update((d) => ({ ...d, marks: [...d.marks, full] }))
    write(() => libraryApi.createMark(full))
    return full.id
  },
  /** The clip shows at once with number 0; the server's number replaces it when the clip is saved. */
  addClip(clip: Omit<Clip, 'id' | 'number'>): string {
    const full: Clip = { ...clip, id: libraryId('clip'), number: 0 }
    update((d) => ({ ...d, clips: [...d.clips, full] }))
    write(() => createClipOnServer(full))
    return full.id
  },
  /**
   * Save a clip (#7; #8's Clip button saves through the same call). It shows at once; the promise answers with the
   * clip as the server saved it, named `Clip N` from the server's number, and rejects if the server refused.
   */
  saveClip(clip: Pick<Clip, 'groupId' | 'streamId' | 'inT' | 'outT' | 'at' | 'durationMs'> & Pick<Partial<Clip>, 'cameraKey' | 'tags'>): Promise<Clip> {
    return insertClip(clip).saved
  },
  /**
   * Add another angle (#57): a new clip of its own (own id, own number and `Clip N` name from the server) with the same group, In, Out and tags as
   * `clipId`, from `streamId`. It shows at once (`clip`, number 0); `saved` answers with the clip as the server stored it. Null when there is no such clip, or it is imported.
   */
  addClipAngle(clipId: string, streamId: string): { clip: Clip; saved: Promise<Clip> } | null {
    const src = data.clips.find((c) => c.id === clipId)
    if (!src || src.imported) return null // an imported clip has no camera, so no other angle
    return insertClip({ groupId: src.groupId, streamId, inT: src.inT, outT: src.outT, at: src.at, durationMs: src.durationMs, tags: [...src.tags] })
  },
  /** Trim a clip's In and Out (#7 edit mode): shows at once, then the API is told. */
  updateClip(clipId: string, patch: { inT?: string; outT?: string }) {
    update((d) => ({
      ...d,
      clips: d.clips.map((c) => {
        if (c.id !== clipId) return c
        const n = { ...c, ...patch }
        return { ...n, durationMs: Number((BigInt(n.outT) - BigInt(n.inT)) / 1_000_000n) }
      }),
    }))
    write(() => libraryApi.patchClip(clipId, patch))
  },
  /**
   * Change a clip's own camera (#57): shows at once, then the API is told (`streamId`, and the camera's key when this replay knows it).
   * A clip that is still pending is patched after the server has made it (the writes go in order).
   */
  setClipCamera(clipId: string, streamId: string) {
    const cur = data.clips.find((c) => c.id === clipId)
    if (!cur || cur.imported || cur.streamId === streamId) return
    const cameraKey = cameraKeys.get(cur.groupId)?.get(streamId)
    update((d) => ({ ...d, clips: d.clips.map((c) => (c.id === clipId ? { ...c, streamId, ...(cameraKey ? { cameraKey } : {}) } : c)) }))
    write(() => libraryApi.patchClip(clipId, { streamId, ...(cameraKey ? { cameraKey } : {}) }))
  },
  /**
   * Rename a clip (#8): shows at once; the promise resolves when the API has stored it and rejects when it refused
   * (the library is read again then, which puts the old name back).
   */
  renameClip(clipId: string, name: string): Promise<void> {
    update((d) => ({ ...d, clips: d.clips.map((c) => (c.id === clipId ? { ...c, name } : c)) }))
    return new Promise<void>((resolve, reject) => {
      write(async () => {
        try {
          await libraryApi.patchClip(clipId, { name })
          resolve()
        } catch (e) {
          reject(e)
          throw e
        }
      })
    })
  },
  /**
   * Rename a mark (#71): shows at once; an empty name clears it (the row reads `Mark <n>` again) and is sent as `name: ""`.
   * Resolves when the API has stored it, rejects when it refused (the library is read again then).
   */
  renameMark(markId: string, name: string): Promise<void> {
    update((d) => ({
      ...d,
      marks: d.marks.map((m) => {
        if (m.id !== markId) return m
        const { name: _old, ...rest } = m
        return name ? { ...rest, name } : rest
      }),
    }))
    return new Promise<void>((resolve, reject) => {
      write(async () => {
        try {
          await libraryApi.renameMark(markId, name)
          resolve()
        } catch (e) {
          reject(e)
          throw e
        }
      })
    })
  },
  /** Set a clip's saved speed (ADR-0015): shows at once and saves the clip; rejects when the API refused (the library is read again then). */
  setClipSpeed(clipId: string, speed: number): Promise<void> {
    update((d) => ({ ...d, clips: d.clips.map((c) => (c.id === clipId ? { ...c, speed } : c)) }))
    return new Promise<void>((resolve, reject) => {
      write(async () => {
        try {
          await libraryApi.patchClip(clipId, { speed })
          resolve()
        } catch (e) {
          reject(e)
          throw e
        }
      })
    })
  },
  /** Set a clip's tags (#8 Tags row): shows at once; resolves when the API has stored it, rejects when it refused. */
  setClipTags(clipId: string, tags: string[]): Promise<void> {
    update((d) => ({ ...d, clips: d.clips.map((c) => (c.id === clipId ? { ...c, tags } : c)) }))
    return new Promise<void>((resolve, reject) => {
      write(async () => {
        try {
          await libraryApi.patchClip(clipId, { tags })
          resolve()
        } catch (e) {
          reject(e)
          throw e
        }
      })
    })
  },
  deleteMark(markId: string) {
    update((d) => ({ ...d, marks: d.marks.filter((m) => m.id !== markId) }))
    write(() => libraryApi.deleteMark(markId))
  },
  /** Delete several marks: gone at once, one write each. Resolves to the ids the API refused (they come back on the reload that follows). */
  async deleteMarks(markIds: string[]): Promise<string[]> {
    const ids = new Set(markIds)
    update((d) => ({ ...d, marks: d.marks.filter((m) => !ids.has(m.id)) }))
    const ok = await Promise.all(markIds.map((id) => write(() => libraryApi.deleteMark(id))))
    return markIds.filter((_, i) => !ok[i])
  },

  createPlaylist(name: string, groupId: string, opts: { autoPlay?: boolean } = {}): string {
    const playlist: Playlist = { id: libraryId('playlist'), name, groupId, items: [], ...(opts.autoPlay !== undefined ? { autoPlay: opts.autoPlay } : {}) }
    update((d) => ({ ...d, playlists: [...d.playlists, playlist] }))
    write(async () => {
      // The server gives a new playlist a copy of the system's transition defaults (#308, #330): take them, under what was changed here meanwhile.
      const given = await libraryApi.createPlaylist(playlist)
      const audio = given?.audioTransition
      const video = given?.videoTransition
      if (audio || video)
        update((d) => ({
          ...d,
          playlists: d.playlists.map((p) =>
            p.id === playlist.id ? { ...p, ...(audio ? { audioTransition: { ...audio, ...p.audioTransition } } : {}), ...(video ? { videoTransition: { ...video, ...p.videoTransition } } : {}) } : p,
          ),
        }))
    })
    return playlist.id
  },
  updatePlaylist(id: string, patch: Partial<Pick<Playlist, 'name' | 'endAction' | 'autoPlay'>>) {
    update((d) => ({ ...d, playlists: d.playlists.map((p) => (p.id === id ? { ...p, ...patch } : p)) }))
    write(() => libraryApi.patchPlaylist(id, patch))
  },
  /** Change only the named audio transition settings of a playlist (#309). Allowed while it plays. */
  setPlaylistTransition(id: string, patch: PlaylistAudioTransition) {
    update((d) => ({ ...d, playlists: d.playlists.map((p) => (p.id === id ? { ...p, audioTransition: { ...p.audioTransition, ...patch } } : p)) }))
    write(() => libraryApi.patchPlaylist(id, { audioTransition: patch }))
  },
  /** Set the named settings on several entries in one save (#309). Each entry keeps its other overrides. */
  setItemsTransition(playlistId: string, indexes: number[], patch: AudioTransition) {
    editItems(playlistId, (items) => items.map((it, i) => (indexes.includes(i) ? { ...it, audioTransition: { ...it.audioTransition, ...patch } } : it)))
  },
  /** Remove one override, or all of them without `key`, from several entries in one save (#309): they follow the playlist again. */
  resetItemsTransition(playlistId: string, indexes: number[], key?: keyof AudioTransition) {
    editItems(playlistId, (items) => withoutOverrides(items, 'audioTransition', indexes, key))
  },
  /** Change only the named video transition settings of a playlist (#331). Allowed while it plays. */
  setPlaylistVideoTransition(id: string, patch: PlaylistVideoTransition) {
    update((d) => ({ ...d, playlists: d.playlists.map((p) => (p.id === id ? { ...p, videoTransition: { ...p.videoTransition, ...patch } } : p)) }))
    write(() => libraryApi.patchPlaylist(id, { videoTransition: patch }))
  },
  /** Set the named video settings on several entries in one save (#331). Each entry keeps its other overrides. */
  setItemsVideoTransition(playlistId: string, indexes: number[], patch: VideoTransition) {
    editItems(playlistId, (items) => items.map((it, i) => (indexes.includes(i) ? { ...it, videoTransition: { ...it.videoTransition, ...patch } } : it)))
  },
  /** Like `resetItemsTransition`, for the video overrides (#331). The audio ones stay. */
  resetItemsVideoTransition(playlistId: string, indexes: number[], key?: keyof VideoTransition) {
    editItems(playlistId, (items) => withoutOverrides(items, 'videoTransition', indexes, key))
  },
  deletePlaylist(id: string) {
    update((d) => ({ ...d, playlists: d.playlists.filter((p) => p.id !== id) }))
    write(() => libraryApi.deletePlaylist(id))
  },
  addItem(playlistId: string, clipId: string): Promise<void> {
    if (!data.clips.some((c) => c.id === clipId)) return Promise.resolve()
    // A new entry has no speed of its own: it follows its clip (ADR-0015). It starts from a copy of its clip's channels (ADR-0022): the clip's list when
    // it has one, none when its clip has audio off; otherwise the server fills in all of its camera's channels on save. The entry's list is its own after.
    const clip = data.clips.find((c) => c.id === clipId)
    const list = clip?.audioChannels ? [...clip.audioChannels] : clip?.audio === false ? [] : undefined
    return editItems(playlistId, (items) => [...items, { clipId, enabled: true, ...(list ? { audioChannels: list } : {}) }])
  },
  /**
   * A new entry for `clipId` right below the entry at `index`, silent when that entry is (otherwise all its camera's channels, ADR-0022) and no speed of its own (it follows its clip, ADR-0015) (#57). Nothing else moves.
   * `atEnd`: it goes at the end of the list instead (while the playlist plays, ADR-0016); silence is still the entry at `index`'s.
   */
  addItemAfter(playlistId: string, index: number, clipId: string, atEnd = false): Promise<void> {
    if (!data.clips.some((c) => c.id === clipId)) return Promise.resolve()
    return editItems(playlistId, (items) => {
      const at = items[index]
      if (!at) return items
      const next = [...items]
      next.splice(atEnd ? next.length : index + 1, 0, { clipId, enabled: true, ...(playsNone(at) ? { audioChannels: [] } : {}) })
      return next
    })
  },
  /**
   * A copy of the entry at `index` (#300): same clip, camera, channels and on/off, and the same speed when it has one of its own (else it follows its clip,
   * ADR-0015). It has no `entryId`, so the server gives it its own (ADR-0016). It goes right below that entry, or at the end with `atEnd` (while the playlist plays).
   */
  duplicateItem(playlistId: string, index: number, atEnd = false): Promise<void> {
    return editItems(playlistId, (items) => {
      const src = items[index]
      if (!src) return items
      const { entryId: _id, audio: _old, audioChannels, ...rest } = src
      const list = audioChannels ? [...audioChannels] : playsNone(src) ? [] : undefined
      const next = [...items]
      next.splice(atEnd ? next.length : index + 1, 0, { ...rest, ...(list ? { audioChannels: list } : {}) })
      return next
    })
  },
  /** Take every entry of a clip out of a playlist (#8 Playlist row). */
  removeClipFromPlaylist(playlistId: string, clipId: string): Promise<void> {
    return editItems(playlistId, (items) => (items.some((i) => i.clipId === clipId) ? items.filter((i) => i.clipId !== clipId) : items))
  },
  removeItem(playlistId: string, index: number) {
    editItems(playlistId, (items) => items.filter((_, i) => i !== index))
  },
  /** Undo of `removeItem` (ADR-0016): the same entry object goes back at `index` (or the end), so its `entryId`, speed and skip state come back and the server keeps the id. */
  restoreItem(playlistId: string, index: number, item: Playlist['items'][number]) {
    editItems(playlistId, (items) => {
      const next = [...items]
      next.splice(Math.min(Math.max(0, index), next.length), 0, item)
      return next
    })
  },
  moveItem(playlistId: string, index: number, by: -1 | 1) {
    editItems(playlistId, (items) => {
      const a = items[index]
      const b = items[index + by]
      if (!a || !b) return items
      const next = [...items]
      next[index] = b
      next[index + by] = a
      return next
    })
  },
  /** Drag and drop (#10): the entry at `from` lands just above the entry that was at `target` (`target` may be the length: the end). */
  moveItemAbove(playlistId: string, from: number, target: number) {
    editItems(playlistId, (items) => {
      if (!items[from] || target === from || target === from + 1) return items
      const next = [...items]
      const [it] = next.splice(from, 1)
      next.splice(from < target ? target - 1 : target, 0, it!)
      return next
    })
  },
  /** The camera one entry plays from (#57); the clip itself is unchanged. Applies from the entry's next play. */
  setItemCamera(playlistId: string, index: number, streamId: string) {
    const clipId = data.playlists.find((p) => p.id === playlistId)?.items[index]?.clipId
    if (data.clips.find((c) => c.id === clipId)?.imported) return // an imported clip has no camera
    editItems(playlistId, (items) => (items[index] && items[index]!.streamId !== streamId ? items.map((it, i) => (i === index ? { ...it, streamId } : it)) : items))
  },
  /**
   * Turn one channel of one entry on or off (ADR-0022). `all` is the camera's channel indices: an entry with no list yet plays all of them
   * (or none, when an old `audio: false` says so). The list may become empty, which is silent. The old `audio` flag is not written again.
   */
  toggleItemChannel(playlistId: string, index: number, channel: number, all: number[]) {
    editItems(playlistId, (items) =>
      items.map((it, i) => {
        if (i !== index) return it
        const now = channelsPlayed(it, all)
        const next = now.includes(channel) ? now.filter((c) => c !== channel) : [...now, channel].sort((a, b) => a - b)
        const { audio: _old, ...rest } = it
        return { ...rest, audioChannels: next }
      }),
    )
  },
  /**
   * Turn one channel of a clip on or off for when it is played on its own (ADR-0022): shows at once, then the API is told. `all` is the camera's
   * channel indices: a clip with no list yet plays all of them (or none, when its `audio` is false). The list may become empty, which is silent.
   * An entry made from the clip earlier keeps its own list.
   */
  toggleClipChannel(clipId: string, channel: number, all: number[]) {
    const cur = data.clips.find((c) => c.id === clipId)
    if (!cur) return
    const now = channelsPlayed(cur, all)
    const audioChannels = now.includes(channel) ? now.filter((c) => c !== channel) : [...now, channel].sort((a, b) => a - b)
    update((d) => ({ ...d, clips: d.clips.map((c) => (c.id === clipId ? { ...c, audioChannels } : c)) }))
    write(() => libraryApi.patchClip(clipId, { audioChannels }))
  },
  /** The skip box of one entry (ADR-0016): an entry that is not enabled is never played by a run. Saves the playlist, also while it runs. */
  setItemEnabled(playlistId: string, index: number, enabled: boolean) {
    editItems(playlistId, (items) => (items[index] && (items[index]!.enabled !== false) !== enabled ? items.map((it, i) => (i === index ? { ...it, enabled } : it)) : items))
  },
  /** Empty a playlist; the clips stay. */
  clearItems(playlistId: string) {
    editItems(playlistId, (items) => (items.length ? [] : items))
  },
  /** The Auto-play switch of a playlist: stored only. */
  setAutoPlay(playlistId: string, autoPlay: boolean) {
    update((d) => ({ ...d, playlists: d.playlists.map((p) => (p.id === playlistId ? { ...p, autoPlay } : p)) }))
    write(() => libraryApi.patchPlaylist(playlistId, { autoPlay }))
  },
  /**
   * Save as (#10): the server copies the playlist (entries, cameras and Track choices) under a new name. Earlier changes
   * are sent first, so the copy sees them. Answers with the new playlist's id; rejects when the server refused.
   */
  async copyPlaylist(playlistId: string, name: string): Promise<string> {
    pending++ // a library read meanwhile must not drop the copy
    try {
      await queue
      const copy = await libraryApi.copyPlaylist(playlistId, name)
      update((d) => ({ ...d, playlists: [...d.playlists, copy] }))
      return copy.id
    } finally {
      release()
    }
  },
  /** Resolves when every edit made so far has been sent to the server (the backend runner reads the playlist from there). */
  async settled(): Promise<void> {
    await queue
  },
  /** The playlist open on the Playlist tab of a group: kept in this browser, not on the server. */
  openPlaylist(groupId: string, playlistId: string) {
    update((d) => ({ ...d, openPlaylists: { ...d.openPlaylists, [groupId]: playlistId } }))
  },
  /** An entry's own speed (ADR-0015): saves the playlist, also when the value equals the clip's. */
  setItemSpeed(playlistId: string, index: number, speed: number) {
    editItems(playlistId, (items) => items.map((it, i) => (i === index ? { ...it, speed } : it)))
  },

  addOutput(): string {
    const id = newId('out')
    update((d) => ({ ...d, outputs: [...d.outputs, { id, name: `Replay ${d.outputs.length + 1}`, uri: '' }] }))
    return id
  },
  updateOutput(id: string, patch: Partial<Omit<Output, 'id'>>) {
    update((d) => ({ ...d, outputs: d.outputs.map((o) => (o.id === id ? { ...o, ...patch } : o)) }))
  },
  removeOutput(id: string) {
    update((d) => ({ ...d, outputs: d.outputs.filter((o) => o.id !== id) }))
  },

  /** The on-air light (#11): the source of the replay's tally. Not kept, and no screen calls it yet. */
  setTally(on: boolean) {
    tally = on
    publish()
  },

  updateSettings(patch: Partial<Settings>) {
    update((d) => ({ ...d, settings: { ...d.settings, ...patch } }))
  },

  /** Forget every output and reset the settings. Marks, clips and playlists are kept by the API, and the recordings stay in the store. */
  clearStudioData() {
    set({ ...emptyUserData(), marks: data.marks, clips: data.clips, playlists: data.playlists })
  },
}
