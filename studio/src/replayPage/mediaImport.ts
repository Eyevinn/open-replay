import { useSyncExternalStore } from 'react'
import { ApiError } from '../lib/api'
import { libraryApi, type ImportJob } from '../lib/libraryApi'
import { loadLibrary } from '../state/store'
import { toast } from './overlays'

/**
 * The import queue (#239, on #238). The API holds the jobs and runs them one at a time; this is the Studio's copy of the list, read again every
 * second while a job waits or runs. When a job turns finished its clip is on the API, so the library is read again and the clip appears in the
 * Clips tab. Failed jobs add no clip.
 */
let jobs: ImportJob[] = []
let scope: string | undefined
const listeners = new Set<() => void>()
const set = (j: ImportJob[]) => {
  jobs = j
  listeners.forEach((l) => l())
}

export const useImports = (): ImportJob[] =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => jobs,
  )

/** How often the list is read while a job is waiting or running, ms. Tests make it short. */
export const importPoll = { ms: 1000 }

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const isLiveImport = (j: ImportJob) => j.state === 'waiting' || j.state === 'downloading' || j.state === 'importing'
export const isDoneImport = (j: ImportJob) => j.state === 'finished' || j.state === 'failed'

let timer: ReturnType<typeof setTimeout> | undefined
function schedule() {
  clearTimeout(timer)
  timer = undefined
  if (!jobs.some(isLiveImport)) return
  timer = setTimeout(() => void loadImports(scope), importPoll.ms)
}

/** Read the list from the API. A job that was live and is now finished brings the library up to date. A failed read keeps what is shown. */
export async function loadImports(groupId?: string): Promise<void> {
  scope = groupId
  try {
    const next = await libraryApi.listImports(groupId)
    if (Array.isArray(next)) {
      const done = next.some((n) => n.state === 'finished' && jobs.some((o) => o.jobId === n.jobId && isLiveImport(o)))
      set(next)
      if (done) void loadLibrary()
    }
  } catch {
    /* keep the list as it is */
  }
  schedule()
}

/** Start an import into the group. Resolves true when the API took it. */
export async function startImport(groupId: string, connectionId: string, key: string): Promise<boolean> {
  try {
    const job = await libraryApi.startImport(groupId, connectionId, key)
    set([...jobs.filter((j) => j.jobId !== job.jobId), job])
    schedule()
    toast('Added to the import list.')
    return true
  } catch (e) {
    toast(`Could not import the file: ${why(e)}`)
    return false
  }
}

/** How a part that failed on the network is tried again, before the upload stops (it can be continued). Tests make the pause short. */
export const uploadRetry = { tries: 3, delayMs: 1000 }

const kept = (e: unknown) => e instanceof ApiError && e.status >= 400 && e.status < 500

/**
 * Import a file from this computer (#240): send it to the API in parts, in order, then start the import. Asks the API first, so a file above
 * Strom's limit, or one that does not fit on the API's disk, is refused with the reason before any part is sent. An upload that was interrupted
 * (the same file again, name, size and date) is continued from the first part the API does not have. Resolves null when the import was started, else the message to show.
 * `onProgress` gets the share sent, 0 to 1. A part that fails is tried again; when it keeps failing the message says the upload can be continued.
 */
export async function startLocalImport(groupId: string, file: File, onProgress: (share: number) => void, signal?: AbortSignal): Promise<string | null> {
  try {
    const up = await libraryApi.createUpload(file.name, file.size, `${file.name}|${file.size}|${file.lastModified}`)
    onProgress(Math.min(1, (up.parts * up.partBytes) / file.size))
    for (let n = up.parts; n < up.totalParts; n++) {
      const part = file.slice(n * up.partBytes, Math.min(file.size, (n + 1) * up.partBytes))
      for (let attempt = 1; ; attempt++) {
        if (signal?.aborted) throw new Error('The upload was stopped. Choose the file again to continue it.')
        try {
          await libraryApi.uploadPart(up.uploadId, n, part, signal)
          break
        } catch (e) {
          if (kept(e) || attempt >= uploadRetry.tries || signal?.aborted) throw e
          await new Promise((r) => setTimeout(r, uploadRetry.delayMs))
        }
      }
      onProgress(Math.min(1, ((n + 1) * up.partBytes) / file.size))
    }
    const job = await libraryApi.startLocalImport(groupId, up.uploadId)
    set([...jobs.filter((j) => j.jobId !== job.jobId), job])
    schedule()
    toast('Added to the import list.')
    return null
  } catch (e) {
    return `${why(e)}${kept(e) ? '' : ' Choose the same file again to continue the upload.'}`
  }
}

/** The cross: cancels a waiting or running job, drops a finished or failed one (its clip stays). */
export async function removeImport(job: ImportJob): Promise<void> {
  try {
    if (isLiveImport(job)) {
      const next = await libraryApi.cancelImport(job.jobId)
      set(jobs.map((j) => (j.jobId === job.jobId ? (next ?? j) : j)))
    } else {
      set(jobs.filter((j) => j.jobId !== job.jobId))
      await libraryApi.removeImport(job.jobId)
    }
  } catch (e) {
    toast(`Could not remove the import: ${why(e)}`)
    await loadImports(scope)
  }
  schedule()
}

export async function clearFinishedImports(): Promise<void> {
  await Promise.all(jobs.filter(isDoneImport).map((j) => removeImport(j)))
}

/** For tests: forget everything and stop reading. */
export function resetImports(): void {
  clearTimeout(timer)
  timer = undefined
  jobs = []
  scope = undefined
  listeners.forEach((l) => l())
}
