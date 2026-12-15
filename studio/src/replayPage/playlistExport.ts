import { useSyncExternalStore } from 'react'
import { libraryApi } from '../lib/libraryApi'
import { actions } from '../state/store'
import { toast } from './overlays'

/**
 * Exporting the open playlist as an MP4 (#141). One export at a time, as on the API. The state lives here, not in the tab, so it goes on
 * when the operator leaves the Playlist tab and comes back: `null` is idle, a number is the percent done.
 */
let percent: number | null = null
const listeners = new Set<() => void>()
const set = (p: number | null) => {
  percent = p
  listeners.forEach((l) => l())
}

export const useExporting = (): number | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => percent,
  )

/** How often the job is read, ms. Tests make it short. */
export const exportPoll = { ms: 1000 }

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Hand the finished file to the browser: a link to the API's download route, which names the file after the playlist. */
function download(url: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = ''
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export async function startPlaylistExport(playlistId: string): Promise<void> {
  if (percent !== null) return
  set(0)
  try {
    // The API reads the playlist from the server: send the edits first.
    await actions.settled()
    let job = await libraryApi.startExport(playlistId)
    while (job.state === 'starting' || job.state === 'running') {
      set(Math.min(99, Math.floor(job.progress * 100)))
      await wait(exportPoll.ms)
      job = await libraryApi.exportJob(job.jobId)
    }
    if (job.state === 'failed') throw new Error(job.error ?? 'unknown reason')
    set(100)
    download(libraryApi.exportFileUrl(job.jobId))
    toast('Exported. The download starts.')
  } catch (e) {
    toast(`Could not export the playlist: ${why(e)}`)
  } finally {
    set(null)
  }
}
