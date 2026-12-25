// The export queue in the Output panel (#192): the four states of the mockup, the row states, cancel, Clear finished, Retry, Download
// and the rebuild from GET /exports after a reload. The API is a small in-memory fake (`../lib/api`).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Job = { destination?: string; bucket?: string; key?: string; retryable?: boolean; fileGone?: string; jobId: string; kind?: string; playlistId?: string; clipId?: string; camera?: string; name: string; clips: number; state: string; progress: number; totalMs: number; error?: string }
const srv = vi.hoisted(() => ({
  jobs: [] as Record<string, unknown>[],
  imports: [] as Record<string, unknown>[],
  calls: [] as string[],
  refuse: null as string | null,
  next: 1,
}))
vi.mock('../lib/api', () => {
  class ApiError extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message)
    }
  }
  const api = async (path: string, init?: { method?: string }) => {
    const method = init?.method ?? 'GET'
    srv.calls.push(`${method} ${path}`)
    if (path === '/exports' && method === 'GET') return structuredClone(srv.jobs)
    if (path === '/imports' && method === 'GET') return structuredClone(srv.imports)
    const del = /^\/exports\/(.+)$/.exec(path)
    if (del && method === 'DELETE') {
      srv.jobs = srv.jobs.filter((j) => j.jobId !== del[1])
      return null
    }
    const retry = /^\/exports\/(.+)\/retry$/.exec(path)
    if (retry && method === 'POST') {
      srv.calls.push('retried')
      const j = srv.jobs.find((x) => x.jobId === retry[1])!
      Object.assign(j, { state: 'uploading', error: undefined, retryable: undefined })
      return structuredClone(j)
    }
    const start = /^\/playlists\/(.+)\/export$/.exec(path)
    if (start && method === 'POST') {
      if (srv.refuse) throw new ApiError(srv.refuse, 409)
      const job = { jobId: `n${srv.next++}`, playlistId: decodeURIComponent(start[1]!), name: 'Again', clips: 2, state: 'waiting', progress: 0, totalMs: 12000 }
      srv.jobs.push(job)
      return job
    }
    const clipStart = /^\/clips\/(.+)\/export$/.exec(path)
    if (clipStart && method === 'POST') {
      if (srv.refuse) throw new ApiError(srv.refuse, 409)
      const job = { jobId: `n${srv.next++}`, kind: 'clip', clipId: decodeURIComponent(clipStart[1]!), camera: 'Camera 2', name: 'Goal', clips: 1, state: 'waiting', progress: 0, totalMs: 12000 }
      srv.jobs.push(job)
      return job
    }
    return []
  }
  return { api, ApiError, API_URL: 'http://api.test' }
})

import { ImportQueue } from './ImportQueue'
import { resetImports } from './mediaImport'
import { ExportQueue, clock, metaOf } from './ExportQueue'
import { OverlayHost } from './overlays'
import { resetOverlays } from './overlays/overlayStore'
import { exportPoll, resetExports, startClipExport, startPlaylistExport } from './playlistExport'

const job = (id: string, state: string, extra: Partial<Job> = {}): Job => ({ jobId: id, playlistId: 'p1', name: `List ${id}`, clips: 5, state, progress: 0, totalMs: 38000, ...extra })
const rows = () => [...document.querySelectorAll<HTMLElement>('.exrow')]
const downloads: string[] = []

beforeEach(() => {
  srv.jobs = []
  srv.calls.length = 0
  srv.refuse = null
  srv.next = 1
  downloads.length = 0
  exportPoll.ms = 1000
  resetOverlays()
  resetExports()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.href)
  })
})
afterEach(() => {
  cleanup()
  resetExports()
  resetImports()
  srv.imports = []
  vi.restoreAllMocks()
})

const setup = async () => {
  render(
    <>
      <ExportQueue />
      <OverlayHost />
    </>,
  )
  await act(async () => {})
}

describe('the export queue', () => {
  it('formats the meta line', () => {
    expect(clock(38_000)).toBe('00:38')
    expect(metaOf(job('a', 'waiting') as never)).toBe('Playlist · 5 clips · 00:38')
    expect(metaOf(job('a', 'waiting', { clips: 1 }) as never)).toBe('Playlist · 1 clip · 00:38')
  })

  it('shows the empty state with a zero count and no Clear finished', async () => {
    await setup()
    expect(screen.getByText('No exports yet. Press Export on a playlist or a clip and it shows up here.')).toBeTruthy()
    expect(document.querySelector('.excount')!.textContent).toBe('0')
    expect(screen.queryByText('Clear finished')).toBeNull()
  })

  it('shows one running export with a tag and a progress bar, and no time left', async () => {
    srv.jobs = [job('a', 'running', { progress: 0.4 })]
    await setup()
    expect(rows()).toHaveLength(1)
    expect(within(rows()[0]!).getByText('List a')).toBeTruthy()
    expect(within(rows()[0]!).getByText('Playlist · 5 clips · 00:38')).toBeTruthy()
    expect(within(rows()[0]!).getByText('Exporting')).toBeTruthy()
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40')
    expect(document.querySelector('.excount')!.textContent).toBe('1')
    expect(screen.queryByText(/left/i)).toBeNull()
  })

  it('shows a running job without progress as Exporting only', async () => {
    srv.jobs = [job('a', 'starting')]
    await setup()
    expect(within(rows()[0]!).getByText('Exporting')).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('shows the order Export was pressed: one Exporting, two Waiting, then Download, and Failed with Retry and the error in the title', async () => {
    srv.jobs = [job('a', 'finished'), job('b', 'failed', { error: 'Strom wrote no file for the export.' }), job('c', 'running', { progress: 0.1 }), job('d', 'waiting'), job('e', 'waiting')]
    await setup()
    expect(rows().map((r) => r.dataset.state)).toEqual(['finished', 'failed', 'running', 'waiting', 'waiting'])
    expect(rows().map((r) => r.querySelector('.exname')!.textContent)).toEqual(['List a', 'List b', 'List c', 'List d', 'List e'])
    expect(within(rows()[0]!).getByText('Download')).toBeTruthy()
    expect(within(rows()[1]!).getByText('Failed')).toBeTruthy()
    expect(within(rows()[1]!).getByText('Retry')).toBeTruthy()
    expect(rows()[1]!.title).toBe('Strom wrote no file for the export.')
    expect(within(rows()[3]!).getByText('Waiting')).toBeTruthy()
  })

  it.each([2, 10])('renders %i exports, each finished one with its Download button, in a list that scrolls and has no fixed height (#207)', async (n) => {
    srv.jobs = Array.from({ length: n }, (_, i) => job(`j${i}`, 'finished'))
    await setup()
    expect(rows()).toHaveLength(n)
    expect(screen.getAllByRole('button', { name: 'Download' })).toHaveLength(n)
    expect(document.querySelectorAll('ul.exlist')).toHaveLength(1)
    expect(document.querySelector('.excount')!.textContent).toBe(String(n))
    const css = readFileSync(resolve(__dirname, 'output.css'), 'utf8')
    const rule = (sel: string) => new RegExp(`\\.rp ${sel}\\{([^}]*)\\}`).exec(css)![1]!
    const list = rule('\\.exlist')
    expect(list).toMatch(/overflow-y:auto/)
    expect(list).toMatch(/flex:1 1 auto/)
    expect(list).not.toMatch(/(^|;)(max-)?height:/)
    expect(rule('\\.exrow')).toMatch(/(^|;)height:3[6-9]px|(^|;)height:40px/)
  })

  it('keeps Imports and Exports in sections of their own that cannot shrink onto each other (#324)', async () => {
    srv.imports = ['downloading', 'waiting', 'finished'].map((state, i) => ({ jobId: `i${i}`, groupId: 'g1', connectionId: 'c', key: `${i}.mp4`, fileName: `file${i}.mp4`, state, progress: 0 }))
    srv.jobs = [job('a', 'finished'), job('b', 'finished'), job('c', 'running'), job('d', 'waiting'), job('e', 'waiting')]
    render(
      <div className="a-ut">
        <ImportQueue />
        <ExportQueue />
      </div>,
    )
    await act(async () => {})
    const imports = screen.getByRole('region', { name: 'Imports' })
    const exports = screen.getByRole('region', { name: 'Exports' })
    for (const [section, name, count] of [[imports, /^Imports/, 3], [exports, /^Exports/, 5]] as const) {
      expect(section.parentElement!.className).toBe('a-ut')
      expect(within(section).getByRole('heading', { name })).toBeTruthy()
      expect(section.querySelectorAll('ul.exlist')).toHaveLength(1)
      expect(section.querySelectorAll('ul.exlist > li.exrow')).toHaveLength(count)
    }
    expect(within(imports).getAllByRole('button', { name: /^Cancel import / })).toHaveLength(2)
    expect(within(imports).getAllByRole('button', { name: /^Remove import / })).toHaveLength(1)
    expect(within(exports).getAllByRole('button', { name: /^Cancel List / })).toHaveLength(3)
    expect(within(exports).getAllByRole('button', { name: /^Remove List / })).toHaveLength(2)
    expect(within(exports).getAllByRole('button', { name: 'Download' })).toHaveLength(2)

    // jsdom does no layout: the floor of a section has to hold its border, padding, heading, the list's margin and one row with the fade.
    const css = readFileSync(resolve(__dirname, 'output.css'), 'utf8')
    const px = (sel: string, prop: RegExp) => Number(prop.exec(new RegExp(`\\.rp ${sel}\\{([^}]*)\\}`).exec(css)![1]!)![1])
    const border = px('\\.exq', /border-top:(\d+)px/)
    const padding = px('\\.exq', /padding-top:(\d+)px/)
    const head = px('\\.exhead', /min-height:(\d+)px/)
    const margin = px('\\.exlist', /margin:(\d+)px/)
    const list = px('\\.exlist', /min-height:(\d+)px/)
    expect(list).toBeGreaterThanOrEqual(px('\\.exrow', /(?:^|;)height:(\d+)px/) + px('\\.exlist', /padding:0 0 (\d+)px/))
    expect(px('\\.a-ut>\\.exq', /min-height:(\d+)px/)).toBeGreaterThanOrEqual(border + padding + head + margin + list)
    expect(css).toMatch(/\.rp \.a-ut\{[^}]*overflow:auto/)
  })

  it('keeps the heading and Clear finished outside the scrolling list', async () => {
    srv.jobs = [job('a', 'finished'), job('b', 'waiting')]
    await setup()
    const list = document.querySelector('ul.exlist')!
    expect(list.contains(screen.getByText('Clear finished'))).toBe(false)
    expect(list.contains(document.querySelector('.exhead h3'))).toBe(false)
  })

  it('rebuilds the queue from GET /exports when the panel mounts again (a reload)', async () => {
    srv.jobs = [job('a', 'finished'), job('b', 'waiting')]
    await setup()
    cleanup()
    resetExports()
    expect(document.querySelectorAll('.exrow')).toHaveLength(0)
    await setup()
    expect(rows().map((r) => r.dataset.state)).toEqual(['finished', 'waiting'])
    expect(srv.calls.filter((c) => c === 'GET /exports').length).toBeGreaterThanOrEqual(2)
  })

  it('polls while a job is live and shows the next job taking over, then stops polling', async () => {
    exportPoll.ms = 10
    srv.jobs = [job('a', 'running', { progress: 0.5 }), job('b', 'waiting')]
    await setup()
    srv.jobs = [job('a', 'finished'), job('b', 'running', { progress: 0.1 })]
    await vi.waitFor(() => expect(rows().map((r) => r.dataset.state)).toEqual(['finished', 'running']))
    srv.jobs = [job('a', 'finished'), job('b', 'finished')]
    await vi.waitFor(() => expect(rows().map((r) => r.dataset.state)).toEqual(['finished', 'finished']))
    const n = srv.calls.length
    await new Promise((r) => setTimeout(r, 60))
    expect(srv.calls.length).toBe(n)
  })

  it('Download fetches the file only when pressed, and the row stays', async () => {
    srv.jobs = [job('a', 'finished')]
    await setup()
    expect(downloads).toEqual([])
    fireEvent.click(screen.getByText('Download'))
    expect(downloads).toEqual(['http://api.test/api/v1/exports/a/file'])
    expect(rows()).toHaveLength(1)
    // Shown at once, before the API has seen the whole file go out.
    expect(within(rows()[0]!).getByText('Downloaded')).toBeTruthy()
    expect(screen.queryByText('Failed')).toBeNull()
  })

  it('after a reload shows downloaded, expired and failed exports apart, and only the failed one as Failed', async () => {
    srv.jobs = [job('a', 'finished', { fileGone: 'downloaded' }), job('b', 'finished', { fileGone: 'expired' }), job('c', 'failed', { error: 'boom' })]
    await setup()
    cleanup()
    resetExports() // a reload, or another browser: nothing is remembered here
    await setup()
    const [a, b, c] = rows()
    expect(rows().map((r) => r.dataset.state)).toEqual(['downloaded', 'expired', 'failed'])
    expect(within(a!).getByText('Downloaded')).toBeTruthy()
    expect(within(b!).getByText('Expired')).toBeTruthy()
    expect(within(b!).getByRole('button', { name: 'Export again' })).toBeTruthy()
    for (const r of [a!, b!]) {
      expect(within(r).queryByText('Failed')).toBeNull()
      expect(within(r).queryByRole('alert')).toBeNull()
      expect(within(r).queryByText('Download')).toBeNull()
      expect(r.querySelector('.fail')).toBeNull()
      expect(r.classList.contains('failed')).toBe(false)
      expect(r.title).toBe('')
    }
    expect(within(c!).getByText('Failed')).toBeTruthy()
    expect(within(c!).getByRole('alert').textContent).toBe('boom')
  })

  it('Export again on an expired row starts a new job and removes the row, which stays when the API refuses', async () => {
    srv.jobs = [job('a', 'finished', { fileGone: 'expired', playlistId: 'playlist:7' })]
    await setup()
    srv.refuse = 'There are already 20 exports in the list.'
    await act(async () => void fireEvent.click(screen.getByText('Export again')))
    expect(rows().map((r) => r.dataset.state)).toEqual(['expired'])
    expect(srv.calls).not.toContain('DELETE /exports/a')
    srv.refuse = null
    await act(async () => void fireEvent.click(screen.getByText('Export again')))
    await vi.waitFor(() => expect(rows().map((r) => r.querySelector('.exname')!.textContent)).toEqual(['Again']))
    expect(srv.calls).toContain('POST /playlists/playlist%3A7/export')
    expect(srv.calls).toContain('DELETE /exports/a')
  })

  it('pressing Download on a row whose file has expired since it was read shows Expired, not Downloaded', async () => {
    srv.jobs = [job('a', 'finished')]
    await setup()
    srv.jobs = [job('a', 'finished', { fileGone: 'expired' })]
    await act(async () => void fireEvent.click(screen.getByText('Download')))
    expect(rows()[0]!.dataset.state).toBe('expired')
    expect(screen.queryByText('Downloaded')).toBeNull()
  })

  it('the cross on a waiting or running row cancels it on the API, and on a finished row removes it', async () => {
    srv.jobs = [job('a', 'running'), job('b', 'waiting'), job('c', 'finished')]
    await setup()
    fireEvent.click(screen.getByLabelText('Cancel List b'))
    await vi.waitFor(() => expect(srv.calls).toContain('DELETE /exports/b'))
    fireEvent.click(screen.getByLabelText('Cancel List a'))
    fireEvent.click(screen.getByLabelText('Remove List c'))
    await vi.waitFor(() => expect(rows()).toHaveLength(0))
    expect(srv.calls.filter((c) => c.startsWith('DELETE'))).toEqual(['DELETE /exports/b', 'DELETE /exports/a', 'DELETE /exports/c'])
  })

  it('shows why a local export failed as text in its row, with the clip named, and a fallback when the API gave none', async () => {
    srv.jobs = [
      job('a', 'failed', { error: 'Clip "Clip 16": media missing at 19:10:48 UTC, the recording has a gap.', kind: 'clip', clipId: 'clip:16', playlistId: undefined }),
      job('b', 'failed', { error: 'Clip "Clip 13": its media is no longer stored.' }),
      job('c', 'failed'),
    ]
    await setup()
    const [a, b, c] = rows()
    expect(within(a!).getByRole('alert').textContent).toBe('Clip "Clip 16": media missing at 19:10:48 UTC, the recording has a gap.')
    expect(within(b!).getByRole('alert').textContent).toBe('Clip "Clip 13": its media is no longer stored.')
    expect(within(c!).getByRole('alert').textContent).toBe('The export failed.')
  })

  it('Clear finished removes the finished and failed rows and leaves the others', async () => {
    srv.jobs = [job('a', 'finished'), job('b', 'failed', { error: 'x' }), job('c', 'running'), job('d', 'waiting')]
    await setup()
    fireEvent.click(screen.getByText('Clear finished'))
    await vi.waitFor(() => expect(rows().map((r) => r.dataset.state)).toEqual(['running', 'waiting']))
    expect(srv.calls.filter((c) => c.startsWith('DELETE')).sort()).toEqual(['DELETE /exports/a', 'DELETE /exports/b'])
    expect(screen.queryByText('Clear finished')).toBeNull()
  })

  it('Retry starts a new job for the same playlist, put last, and removes the failed row', async () => {
    srv.jobs = [job('a', 'failed', { error: 'boom', playlistId: 'playlist:7' }), job('b', 'waiting')]
    await setup()
    fireEvent.click(screen.getByText('Retry'))
    await vi.waitFor(() => expect(rows().map((r) => r.querySelector('.exname')!.textContent)).toEqual(['List b', 'Again']))
    expect(srv.calls).toContain('POST /playlists/playlist%3A7/export')
    expect(srv.calls).toContain('DELETE /exports/a')
  })

  it('a clip export is a Waiting row with the clip icon, behind a running playlist, and Retry starts the clip again (#183)', async () => {
    srv.jobs = [job('a', 'running', { progress: 0.2 })]
    await setup()
    expect(metaOf({ ...job('x', 'waiting'), kind: 'clip', camera: 'Camera 2', clips: 1, totalMs: 12_000 } as never)).toBe('Clip · Camera 2 · 00:12')
    expect(metaOf({ ...job('x', 'waiting'), kind: 'clip', clips: 1, totalMs: 12_000 } as never)).toBe('Clip · 00:12') // the camera could not be read
    await act(async () => startClipExport('clip:9'))
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(srv.calls).toContain('POST /clips/clip%3A9/export')
    const added = rows()[1]!
    expect(added.getAttribute('data-state')).toBe('waiting')
    expect(within(added).getByText('Waiting')).toBeTruthy()
    expect(within(added).getByText('Clip · Camera 2 · 00:12')).toBeTruthy()
    expect(added.querySelector('[data-icon="film"]')).toBeTruthy()
    expect(rows()[0]!.querySelector('[data-icon="plist"]')).toBeTruthy()
    srv.jobs = [job('f', 'failed', { error: 'boom', kind: 'clip', clipId: 'clip:7', playlistId: undefined })]
    cleanup()
    resetExports()
    await setup()
    fireEvent.click(screen.getByText('Retry'))
    await vi.waitFor(() => expect(srv.calls).toContain('POST /clips/clip%3A7/export'))
    await vi.waitFor(() => expect(srv.calls).toContain('DELETE /exports/f'))
  })

  it('adds a row for every press, even for the same playlist, and says why when the API refuses', async () => {
    await setup()
    await act(async () => {
      await startPlaylistExport('p1')
      await startPlaylistExport('p1')
    })
    expect(rows()).toHaveLength(2)
    expect(srv.calls.filter((c) => c.endsWith('/export'))).toHaveLength(2)
    srv.refuse = 'There are already 20 exports in the list.'
    await act(async () => startPlaylistExport('p1'))
    expect(rows()).toHaveLength(2)
    expect(document.querySelector('[role="status"], .toast')?.textContent ?? document.body.textContent).toContain('Could not export the playlist: There are already 20 exports in the list.')
  })
})

describe('exports to a bucket (#232)', () => {
  const bucketJob = (id: string, state: string, extra: Partial<Job> & Record<string, unknown> = {}): Job => job(id, state, { destination: 'storageconn-1', connectionName: 'Archive MinIO', ...extra } as never)

  it('shows the Uploading step', async () => {
    srv.jobs = [bucketJob('a', 'uploading', { bucket: 'replays', key: 'exports/List a-1.mp4' })]
    await setup()
    expect(within(rows()[0]!).getByText('Uploading')).toBeTruthy()
    expect(rows()[0]!.dataset.state).toBe('uploading')
    expect(within(rows()[0]!).queryByText('Download')).toBeNull()
  })

  it('keeps reading the list while a job uploads, until it is done', async () => {
    exportPoll.ms = 10
    srv.jobs = [bucketJob('a', 'uploading', { bucket: 'replays' })]
    await setup()
    srv.jobs = [bucketJob('a', 'finished', { bucket: 'replays', key: 'exports/List a-1.mp4' })]
    await vi.waitFor(() => expect(rows()[0]!.dataset.state).toBe('finished'))
  })

  it('shows the connection, bucket and key on a done row, and no Download', async () => {
    srv.jobs = [bucketJob('a', 'finished', { bucket: 'replays', key: 'exports/List a-1.mp4' })]
    await setup()
    const r = rows()[0]!
    expect(within(r).getByText('Uploaded')).toBeTruthy()
    expect(r.querySelector('.exwhere')!.textContent).toBe('Archive MinIO · replays/exports/List a-1.mp4')
    expect(within(r).queryByText('Download')).toBeNull()
    expect(within(r).getByRole('button', { name: 'Remove List a' })).toBeTruthy()
  })

  it('shows the error of a failed upload and a Retry that uploads again without a new job', async () => {
    srv.jobs = [bucketJob('a', 'failed', { bucket: 'replays', retryable: true, error: 'The secret key was not accepted (SignatureDoesNotMatch).' })]
    await setup()
    const r = rows()[0]!
    expect(within(r).getByRole('alert').textContent).toBe('The secret key was not accepted (SignatureDoesNotMatch).')
    await act(async () => void fireEvent.click(within(r).getByText('Retry')))
    expect(srv.calls).toContain('POST /exports/a/retry')
    expect(srv.calls.some((c) => c.endsWith('/export'))).toBe(false)
    expect(rows()).toHaveLength(1)
    expect(within(rows()[0]!).getByText('Uploading')).toBeTruthy()
  })

  it('exports again, to the same bucket, when the failed upload has no file left to retry', async () => {
    srv.jobs = [bucketJob('a', 'failed', { error: 'That export has expired. Export again.' })]
    await setup()
    await act(async () => void fireEvent.click(within(rows()[0]!).getByText('Retry')))
    expect(srv.calls.some((c) => c === 'POST /playlists/p1/export')).toBe(true)
    expect(srv.calls).not.toContain('POST /exports/a/retry')
  })

  it('still shows Download for a local export of an API that sends no destination', async () => {
    srv.jobs = [job('a', 'finished')]
    await setup()
    expect(within(rows()[0]!).getByText('Download')).toBeTruthy()
  })
})
