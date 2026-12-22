import { libraryApi, type TagDoc } from '../../lib/libraryApi'
import { ApiError } from '../../lib/api'
import { toast } from '../overlays'
import type { TagActions } from './flows'

// The group's tags on the server (Eyevinn/open-replay#2), with the counts the delete dialog needs kept here so the
// flows can ask for them at once. Changes show at once and are put back by a reload if the server refuses.

type Api = Pick<typeof libraryApi, 'listTags' | 'createTag' | 'renameTag' | 'deleteTag' | 'listClipTags' | 'setClipTags'>

export type TagEdit = { kind: 'rename'; from: string; to: string } | { kind: 'remove'; name: string }

export interface TagStore extends TagActions {
  /** Tags in the server's order (by name) with how many clips carry each. */
  tags(): TagDoc[]
  /** Reads the list from the server. Call it when the page opens and after clips change. */
  refresh(): Promise<void>
  /** A tag with no clip yet ("+" in Clips). */
  create(name: string): Promise<void>
  subscribe(listener: () => void): () => void
  /** A rename or delete was made here (from any menu): the Clips tab's filter follows it. Optional so a fake store may leave it out. */
  onEdit?(listener: (e: TagEdit) => void): () => void
  /** Resolves when the last rename or delete has been sent. */
  settled(): Promise<void>
}

export function createTagStore(groupId: string, api: Api = libraryApi): TagStore {
  let tags: TagDoc[] = []
  let queue: Promise<void> = Promise.resolve()
  const listeners = new Set<() => void>()
  const editors = new Set<(e: TagEdit) => void>()
  const set = (next: TagDoc[]) => {
    tags = next
    listeners.forEach((l) => l())
  }
  // Reads are numbered, so that one that answers late does not put an older list over a newer one.
  let reads = 0
  let applied = 0
  const refresh = async () => {
    const read = ++reads
    const next = await api.listTags(groupId)
    if (read < applied) return
    applied = read
    set(next)
  }

  /** One change at a time, in the order made. A refusal puts the server's list back and says so. */
  const send = (what: string, op: () => Promise<void>) => {
    queue = queue.then(op).catch(async (err) => {
      console.warn(`could not ${what}`, err)
      toast(`Could not ${what}`)
      await refresh().catch(() => {})
    })
  }

  /** The server answers 409 to a rename onto a name that exists, so merge here: retag each clip, then delete the old tag. */
  async function merge(from: string, to: string) {
    for (const c of await api.listClipTags(groupId)) {
      if (!c.tags.includes(from)) continue
      await api.setClipTags(c.id, [...new Set(c.tags.map((t) => (t === from ? to : t)))], c.rev)
    }
    await api.deleteTag(groupId, from)
  }

  return {
    tags: () => tags,
    refresh,
    subscribe: (l) => (listeners.add(l), () => void listeners.delete(l)),
    onEdit: (l) => (editors.add(l), () => void editors.delete(l)),
    settled: () => queue,
    clipCount: (name) => tags.find((t) => t.name === name)?.count ?? 0,
    async create(name) {
      try {
        await api.createTag(groupId, name)
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) throw err
      }
      await refresh()
    },
    rename(from, to) {
      if (from === to) return
      editors.forEach((l) => l({ kind: 'rename', from, to }))
      const old = tags.find((t) => t.name === from)
      const target = tags.find((t) => t.name === to)
      const merged = target ? { name: to, count: target.count + (old?.count ?? 0) } : { name: to, count: old?.count ?? 0 }
      // the new name takes the old one's place; when it exists the two merge into one entry
      set(target ? tags.filter((t) => t.name !== from).map((t) => (t.name === to ? merged : t)) : tags.map((t) => (t.name === from ? merged : t)))
      send('rename the tag', async () => {
        if (target) await merge(from, to)
        else {
          try {
            await api.renameTag(groupId, from, to)
          } catch (err) {
            if (!(err instanceof ApiError && err.status === 409)) throw err
            await merge(from, to) // the name exists after all (our list was old)
          }
        }
        await refresh()
      })
    },
    remove(name) {
      editors.forEach((l) => l({ kind: 'remove', name }))
      set(tags.filter((t) => t.name !== name))
      send('delete the tag', async () => {
        await api.deleteTag(groupId, name)
      })
    },
  }
}
