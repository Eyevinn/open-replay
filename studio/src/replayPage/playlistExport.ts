import { useSyncExternalStore } from 'react'
import { libraryApi, type ExportJob, type StorageConnection } from '../lib/libraryApi'
import { actions } from '../state/store'
import { toast } from './overlays'

/**
 * The export queue (#192, on #141). The API holds the jobs and runs them one at a time; this is the Studio's copy of its list. The state lives
 * here, not in a tab, so it goes on when the operator leaves the Playlist tab, and `loadExports` reads it back from the API after a reload.
 * A finished file is not downloaded by itself: the operator presses Download.
 */
export interface ExportQueue {
  jobs: ExportJob[]
  /** Jobs whose Download this browser has pressed: shown as downloaded at once. The API's `fileGone` decides once it says anything. */
  downloaded: ReadonlySet<string>
}

let queue: ExportQueue = { jobs: [], downloaded: new Set() }
const listeners = new Set<() => void>()
const set = (q: Partial<ExportQueue>) => {
  queue = { ...queue, ...q }
  listeners.forEach((l) => l())
}

export const useExports = (): ExportQueue =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => queue,
  )

/** How often the list is read while a job is waiting or running, ms. Tests make it short. */
export const exportPoll = { ms: 1000 }

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
const isLive = (j: ExportJob) => j.state === 'waiting' || j.state === 'starting' || j.state === 'running' || j.state === 'uploading'
/** The job's file goes to a bucket (#232), not to the browser. */
export const toBucket = (j: ExportJob): boolean => j.destination !== undefined && j.destination !== 'local'
export const isDone = (j: ExportJob) => j.state === 'finished' || j.state === 'failed'

let timer: ReturnType<typeof setTimeout> | undefined
function schedule() {
  clearTimeout(timer)
  timer = undefined
  if (!queue.jobs.some(isLive)) return
  timer = setTimeout(() => void loadExports(), exportPoll.ms)
}

/** Read the list from the API. A failed read keeps what is shown and tries again while something is live. */
export async function loadExports(): Promise<void> {
  try {
    const jobs = await libraryApi.listExports()
    if (Array.isArray(jobs)) set({ jobs })
  } catch {
    /* keep the list as it is */
  }
  schedule()
}

async function enqueue(start: () => Promise<ExportJob>, what: string): Promise<boolean> {
  try {
    // The API reads the playlist or the clip from the server: send the edits first.
    await actions.settled()
    const job = await start()
    set({ jobs: [...queue.jobs.filter((j) => j.jobId !== job.jobId), job] })
    schedule()
    toast('Added to the export list.')
    return true
  } catch (e) {
    toast(`Could not export the ${what}: ${why(e)}`)
    return false
  }
}

/** Add the playlist to the queue. Never blocked by a running export. */
export async function startPlaylistExport(playlistId: string, destination?: string): Promise<boolean> {
  return enqueue(() => libraryApi.startExport(playlistId, destination), 'playlist')
}

/** Add one clip to the queue (#183), behind whatever runs. Never blocked by a running export. */
export async function startClipExport(clipId: string, destination?: string): Promise<boolean> {
  return enqueue(() => libraryApi.startClipExport(clipId, destination), 'clip')
}

/** The cross: cancels a waiting or running job, removes a finished or failed one. */
export async function removeExport(jobId: string): Promise<void> {
  set({ jobs: queue.jobs.filter((j) => j.jobId !== jobId) })
  try {
    await libraryApi.cancelExport(jobId)
  } catch (e) {
    toast(`Could not remove the export: ${why(e)}`)
    await loadExports()
  }
  schedule()
}

export async function clearFinished(): Promise<void> {
  await Promise.all(queue.jobs.filter(isDone).map((j) => removeExport(j.jobId)))
}

/** Retry a failed job, or export an expired one again: a new job for the same playlist or clip, put last; the old row goes (it stays when the new job is refused). */
export async function retryExport(job: ExportJob): Promise<void> {
  // A failed upload keeps its file: the API uploads it again, no new render (#232).
  if (job.retryable) return retryUpload(job)
  const to = toBucket(job) ? job.destination : undefined
  let added = false
  if (job.kind === 'clip' && job.clipId) added = await startClipExport(job.clipId, to)
  else if (job.playlistId) added = await startPlaylistExport(job.playlistId, to)
  if (added) await removeExport(job.jobId)
}

async function retryUpload(job: ExportJob): Promise<void> {
  try {
    const next = await libraryApi.retryExportUpload(job.jobId)
    set({ jobs: queue.jobs.map((j) => (j.jobId === next.jobId ? next : j)) })
  } catch (e) {
    toast(`Could not retry the upload: ${why(e)}`)
    await loadExports()
  }
  schedule()
}

/** Hand the finished file to the browser: a link to the API's download route, which names the file after the playlist or the clip. */
export function downloadExport(job: ExportJob): void {
  const a = document.createElement('a')
  a.href = libraryApi.exportFileUrl(job.jobId)
  a.download = ''
  document.body.appendChild(a)
  a.click()
  a.remove()
  set({ downloaded: new Set([...queue.downloaded, job.jobId]) })
  // The list is not polled once everything is done: read it, so a row whose file had already expired says so.
  void loadExports()
}

/** For tests: forget everything and stop reading. */
export function resetExports(): void {
  clearTimeout(timer)
  timer = undefined
  queue = { jobs: [], downloaded: new Set() }
  listeners.forEach((l) => l())
}
