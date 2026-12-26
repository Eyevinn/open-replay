// The Playlist tab, part A (#10): chips, the dialogs, rows, drag, Next, Clear, Save as and Cue.
// Runs the real store, the real library client and the real controller against a small in-memory fake of the API
// (`../lib/api`), so what is asserted on the wire is what the page would send. Nothing here plays a playlist: that is part B.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resetDestinations } from './exportDestination'
import { exportPoll, resetExports } from './playlistExport'
import { act, cleanup, createEvent, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Doc = Record<string, unknown> & { id: string }
type Item = { clipId: string; enabled?: boolean; streamId?: string; speed?: number; audio?: boolean; audioChannels?: number[]; audioTransition?: { type?: string; durationMs?: number; offsetMs?: number }; videoTransition?: Record<string, unknown> }
const srv = vi.hoisted(() => ({
  clips: [] as Doc[],
  playlists: [] as (Doc & { items: unknown[]; name: string })[],
  calls: [] as { method: string; path: string; json?: unknown }[],
  fail: null as string | null,
  /** The backend runner's answer to GET, and what PUT does: `refuse` makes it a 409 with that message. */
  run: { running: false } as Record<string, unknown>,
  refuse: null as string | null,
  transport409: false,
  gets: 0,
  exportRefuse: null as string | null,
  exportPolls: 0,
  /** What GET /streams answers: the cameras' channels (ADR-0022). */
  streams: [] as Doc[],
  /** What GET /storage-connections lists (#232). */
  buckets: [] as Doc[],
  /** The system's audio transition defaults a new playlist gets (#308). */
  defaults: null as Record<string, unknown> | null,
  /** The system's video transition defaults a new playlist gets (#330). */
  videoDefaults: null as Record<string, unknown> | null,
  /** Whether Strom has audio transitions (#311). */
  transitions: false,
  /** Whether Strom has video transitions (#332). */
  videoSupport: false,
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
  const api = async (path: string, init?: { method?: string; json?: unknown }) => {
    const method = init?.method ?? 'GET'
    const json = init?.json as Record<string, unknown> | undefined
    if (method !== 'GET') srv.calls.push({ method, path, json })
    if (path.startsWith('/groups/g1/playback/playlist')) {
      if (method === 'GET') {
        srv.gets++
        return srv.run
      }
      if (method === 'PUT') {
        if (srv.refuse) throw new ApiError(srv.refuse, 409)
        srv.run = { running: true, state: 'running', playlistId: json!.playlistId, index: 0, total: 3, queued: 1, round: 0 }
        return srv.run
      }
      if (method === 'POST') {
        const t = /playlist\/(pause|resume)/.exec(path)
        if (srv.transport409) {
          srv.run = { running: false, state: 'stopped' }
          throw new ApiError('Clip player A is not running a playlist.', 409)
        }
        if (t) srv.run = { ...srv.run, state: t[1] === 'pause' ? 'paused' : 'running' }
        return srv.run
      }
      srv.run = { ...srv.run, running: false, state: 'stopped' }
      return srv.run
    }
    if (path === '/settings/audio-transition/support') return { transitions: srv.transitions }
    if (path === '/settings/video-transition/support') return { transitions: srv.videoSupport }
    if (path.startsWith('/streams')) return srv.streams
    if (path.startsWith('/clips?')) return srv.clips
    if (path === '/clips' && method === 'POST') {
      const doc = { ...json, id: json!.id as string, number: srv.clips.reduce((n, c) => Math.max(n, Number(c.number ?? 0)), 0) + 1, rev: 'r', createdAt: new Date(Date.now() + srv.clips.length * 1000).toISOString() }
      srv.clips.push(doc)
      return doc
    }
    if (path.startsWith('/playlists?')) return srv.playlists
    if (path.startsWith('/marks?')) return []
    if (/^\/groups\/[^/]+\/tags$/.test(path)) return method === 'GET' ? [] : { name: json!.name, count: 0 }
    if (path === '/playlists' && method === 'POST') {
      const made = { ...(json as Doc), ...(srv.defaults ? { audioTransition: srv.defaults } : {}), ...(srv.videoDefaults ? { videoTransition: srv.videoDefaults } : {}) }
      srv.playlists.push({ items: [], ...made } as never)
      return made
    }
    const exp = /^\/playlists\/(.+)\/export$/.exec(path)
    if (exp) {
      if (srv.exportRefuse) throw new ApiError(srv.exportRefuse, 422)
      srv.exportPolls++
      return { jobId: `j${srv.exportPolls}`, playlistId: decodeURIComponent(exp[1]!), name: 'Highlights', clips: 3, state: path.endsWith('/export') && srv.exportPolls > 1 ? 'waiting' : 'starting', progress: 0, totalMs: 10000 }
    }
    if (path === '/exports') return []
    if (path === '/storage-connections') return { connections: srv.buckets }
    const copy = /^\/playlists\/(.+)\/copy$/.exec(path)
    if (copy) {
      if (srv.fail) throw new ApiError(srv.fail, 500)
      const from = srv.playlists.find((p) => p.id === decodeURIComponent(copy[1]!))!
      const made = { ...structuredClone(from), id: `playlist:copy-${srv.playlists.length}`, name: json!.name as string }
      srv.playlists.push(made)
      return made
    }
    const clip = /^\/clips\/(.+)$/.exec(path)
    if (clip) {
      const doc = srv.clips.find((c) => c.id === decodeURIComponent(clip[1]!))!
      Object.assign(doc, json)
      return doc
    }
    const pl = /^\/playlists\/(.+)$/.exec(path)
    if (pl) {
      const id = decodeURIComponent(pl[1]!)
      if (method === 'DELETE') {
        srv.playlists = srv.playlists.filter((p) => p.id !== id)
        return null
      }
      const doc = srv.playlists.find((p) => p.id === id)!
      Object.assign(doc, json, ...['audioTransition', 'videoTransition'].map((k) => (json?.[k] ? { [k]: { ...(doc[k] as object), ...(json[k] as object) } } : {})))
      return doc
    }
    throw new Error(`unexpected ${method} ${path}`)
  }
  return { api, ApiError, API_URL: 'http://api.test' }
})
vi.mock('../lib/replayApi', async (orig) => ({ ...(await orig<typeof import('../lib/replayApi')>()), cutToProgram: vi.fn() }))

import { cutToProgram } from '../lib/replayApi'
import { ApiError } from '../lib/api'
import { actions, loadLibrary, useData } from '../state/store'
import { replaySetsApi } from '../lib/replaySetsApi'
import { OverlayHost } from './overlays'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { SidePanel } from './ClipsTab'
import { chipTitle, effectiveSpeed, enabledFrom, entryMs, totalMs, stepNext, nextAfterMove, nextAfterRemove, playingIndex, passMark, playedMs, reconcileNext, loadPlaylistCompact } from './playlistTabLogic'
import { fakeReplayClient } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import type { CardRowHooks } from './CardRows'
import type { PrvLoad } from './ClipsTab'

const T0 = 1_000_000_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(s) * 1_000_000_000n).toString()
/** Clip n is `len` seconds long, from camera cam-1 unless said. */
const clipDoc = (n: number, len: number, streamId = 'cam-1'): Doc => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId, inT: ns(n * 100), outT: ns(n * 100 + len), utcMs: 0, tags: [], rev: 'r' })
const item = (n: number, extra: Partial<Item> = {}): Item => ({ clipId: `clip:${n}`, speed: 1, audio: true, ...extra })
const plDoc = (id: string, name: string, items: Item[] = [], groupId = 'g1', autoPlay = true) => ({ id, name, groupId, items, autoPlay, endAction: 'freeze' })

const cameras: Record<string, string | undefined> = { 'cam-1': 'Camera 1', 'cam-2': 'Camera 2' }
const cameraChoices = [
  { streamId: 'cam-1', label: 'Camera 1' },
  { streamId: 'cam-2', label: 'Camera 2' },
  { streamId: 'cam-3', label: 'Camera 3' },
]
let program = 0
async function setup(hooks?: CardRowHooks, keep = false, d?: { screen: 'prv' | 'pgm'; inert: boolean }, prv?: PrvLoad, entryScreen?: 'pgm' | 'prv') {
  if (!keep) await prepare()
  const { client, send } = fakeReplayClient()
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1', { camera: { indexOf: (id) => (id === 'cam-1' ? 0 : id === 'cam-2' ? 1 : null), program } })
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <>
        <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={(id) => cameras[id]} cameras={cameraChoices} card={card} hooks={hooks} prv={prv} entryScreen={entryScreen} />
        <OverlayHost />
      </>
    )
  }
  localStorage.setItem('open-replay.replay.sideTab', 'playlist')
  render(<Host />)
  return { send }
}

/** Cameras with channels (ADR-0022): cam-1 has four, one of them unlabelled; cam-2 has one. */
const channelStreams = () => {
  srv.streams = [
    { id: 'cam-1', channels: [{ index: 0, label: 'Main' }, { index: 1, label: 'Commentary' }, { index: 2, label: '' }, { index: 3, label: 'Crowd' }] },
    { id: 'cam-2', channels: [{ index: 0, label: 'SRC' }] },
  ]
}
const cks = (row: HTMLElement) => [...row.querySelectorAll<HTMLButtonElement>('.ck')]
const chipEls = () => [...document.querySelectorAll<HTMLElement>('.pltabs .pt[data-pl]')].filter((b) => b.style.display !== 'none')
const chips = () => chipEls().map((b) => `${b.querySelector('span')!.textContent} ${b.querySelector('b')!.textContent}`)
const chip = (name: string) => chipEls().find((b) => b.querySelector('span')!.textContent === name)!
const openChip = () => document.querySelector('.pltabs .pt.on')?.querySelector('span')?.textContent
const rows = () => [...document.querySelectorAll<HTMLElement>('.prow')]
const rowNames = () => rows().map((r) => r.querySelector('.n')!.textContent)
const calls = (method: string) => srv.calls.filter((c) => c.method === method)
const downloads: string[] = []
const toastText = () => getOverlayState().toast.text
const dialog = () => screen.getByRole('dialog')
const loaded = () => vi.waitFor(() => expect(chips().length).toBeGreaterThan(0))
const times = () => ['total', 'played', 'left'].map((k) => document.querySelector(`.tfoot [data-k="${k}"]`)?.textContent)
const removeItem = (at = 1) => {
  const bin = rows()[at]!.querySelector('.bin')!
  fireEvent.click(bin) // arms
  fireEvent.click(bin) // removes
}
const press = (key: string) => fireEvent.keyDown(document.body, { key })

const run = (over: Record<string, unknown> = {}) => (srv.run = { running: true, state: 'running', playlistId: 'p1', index: 1, total: 3, queued: 1, round: 0, ...over })
const playBtn = () => document.querySelector<HTMLElement>('#playPl')!
const nowRows = () => rows().flatMap((r, i) => (r.classList.contains('now') ? [i] : []))

describe('playing a playlist (part B)', () => {
  it('Play playlist sends PUT with the playlist, program and Seconds after to clip player A; the button turns into Stop', async () => {
    await setup()
    await loaded()
    expect(playBtn().textContent).toContain('Play playlist')
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(playBtn().textContent).toContain('Stop'))
    expect(calls('PUT').filter((c) => c.path.includes('/playback/'))).toEqual([
      { method: 'PUT', path: '/groups/g1/playback/playlist?player=a', json: { playlistId: 'p1', program: true, secondsAfter: 1 } },
    ])
  })
  it('Play playlist starts from the selected entry (startIndex), also when the clip is there twice', async () => {
    srv.playlists[0]!.items = [item(1), item(2), item(1)]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(rows()[2]!.querySelector('.thumb')!)
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(calls('PUT').filter((c) => c.path.includes('/playback/'))).toHaveLength(1))
    expect(calls('PUT').find((c) => c.path.includes('/playback/'))!.json).toEqual({ playlistId: 'p1', program: true, secondsAfter: 1, startIndex: 2 })
  })
  it('Play playlist with nothing selected leaves startIndex out (entry 1)', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(calls('PUT').filter((c) => c.path.includes('/playback/'))).toHaveLength(1))
    expect(calls('PUT').find((c) => c.path.includes('/playback/'))!.json).toEqual({ playlistId: 'p1', program: true, secondsAfter: 1 })
  })
  it('an entry shows its own camera\'s image in the box, and the placeholder until the picture has loaded (ADR-0024)', async () => {
    srv.playlists[0]!.items = [item(1), item(2, { streamId: 'cam-2' })]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    const img = (i: number) => rows()[i]!.querySelector<HTMLImageElement>('.thumb img')!
    // The entry that follows its clip asks for the clip's camera; the one with its own camera asks for that one.
    expect(img(0).getAttribute('src')).toContain('/clips/clip%3A1/thumbnail?streamId=cam-1&v=')
    expect(img(1).getAttribute('src')).toContain('/clips/clip%3A2/thumbnail?streamId=cam-2&v=')
    expect(rows()[0]!.querySelector('.thumb')!.classList.contains('has')).toBe(false)
    fireEvent.load(img(1))
    expect(rows()[1]!.querySelector('.thumb')!.classList.contains('has')).toBe(true)
    expect(rows()[0]!.querySelector('.thumb')!.classList.contains('has')).toBe(false)
  })
  it('a click selects only the clicked row, also with the same clip twice', async () => {
    srv.playlists[0]!.items = [item(1), item(2), item(1)]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    const sel = () => rows().flatMap((r, i) => (r.classList.contains('sel') ? [i] : []))
    expect(sel()).toEqual([])
    fireEvent.click(rows()[2]!.querySelector('.thumb')!)
    expect(sel()).toEqual([2])
    fireEvent.click(rows()[1]!)
    expect(sel()).toEqual([1])
    fireEvent.click(rows()[0]!.querySelector('.bin')!) // a button does not select
    expect(sel()).toEqual([1])
  })
  it('a double-click on the thumbnail loads the clip on PRV, marks the row edited, shows the notice and plays nothing', async () => {
    const load = vi.fn(() => Promise.resolve())
    const holder: { open: PrvLoad['open'] } = { open: null }
    const prv = { load, get open() { return holder.open }, leave: vi.fn() } as PrvLoad
    await setup(undefined, false, undefined, prv)
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.doubleClick(rows()[1]!.querySelector('.thumb')!)
    expect(load).toHaveBeenCalledTimes(1)
    expect((load.mock.calls[0] as unknown as [Doc])[0].id).toBe('clip:2')
    expect(rows()[1]!.classList.contains('sel')).toBe(true)
    await act(async () => {})
    expect(calls('PUT').filter((c) => c.path.includes('/playback/'))).toEqual([])
    expect(document.querySelector('.editnote')).toBeNull() // not until the clip is on PRV
    holder.open = srv.clips[1] as never
    fireEvent.click(rows()[1]!)
    expect(document.querySelector('.editnote')!.textContent).toBe('Editing Clip 2. Changes it everywhere it is used.')
    expect(rows()[1]!.classList.contains('edited')).toBe(true)
    holder.open = null
    fireEvent.click(rows()[1]!)
    expect(document.querySelector('.editnote')).toBeNull()
    expect(rows()[1]!.classList.contains('edited')).toBe(false)
  })
  it('the same clip on two rows: the new length shows on both once the clip is saved', async () => {
    srv.playlists[0]!.items = [item(1), item(2), item(1)]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect([0, 2].map((i) => rows()[i]!.querySelector('.mono')!.textContent)).toEqual(['00:05', '00:05'])
    await act(async () => {
      actions.updateClip('clip:1', { outT: ns(103) })
    })
    await vi.waitFor(() => expect([0, 2].map((i) => rows()[i]!.querySelector('.mono')!.textContent)).toEqual(['00:03', '00:03']))
  })
  it('a double-click on the name renames and does not play; on a button it does not play either', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.doubleClick(rows()[1]!.querySelector('.n')!)
    expect(screen.getByLabelText('Clip name')).toBeTruthy()
    fireEvent.doubleClick(screen.getByLabelText('Clip name'))
    fireEvent.doubleClick(rows()[1]!.querySelector('.bin')!)
    await act(async () => {})
    expect(calls('PUT').filter((c) => c.path.includes('/playback/'))).toEqual([])
  })
  it('a playlist start asks the backend to cut it to the flow\'s program, and sends no preview (ADR-0013)', async () => {
    await setup()
    await loaded()
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(playBtn().textContent).toContain('Stop'))
    expect(calls('PUT').find((c) => c.path.includes('/playback/playlist'))!.json).toEqual({ playlistId: 'p1', program: true, secondsAfter: 1 })
    expect(toastText()).toBe('')
  })
  it('a refused start (409) says why', async () => {
    srv.refuse = 'Not now.'
    await setup()
    await loaded()
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(toastText()).toBe('Not now.'))
  })
  it('Stop sends DELETE and the button reads Play playlist again', async () => {
    run({ index: 0 })
    await setup()
    await vi.waitFor(() => expect(playBtn().textContent).toContain('Stop'))
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(playBtn().textContent).toContain('Play playlist'))
    expect(calls('DELETE')).toEqual([{ method: 'DELETE', path: '/groups/g1/playback/playlist?player=a', json: undefined }])
  })
  it('an empty playlist toasts "The playlist is empty" and sends nothing', async () => {
    srv.playlists = [plDoc('p1', 'Highlights', [])]
    await setup()
    await vi.waitFor(() => expect(chips().length).toBe(1))
    fireEvent.click(playBtn())
    expect(toastText()).toBe('The playlist is empty')
    expect(calls('PUT')).toEqual([])
  })
  it("shows the backend's 409 message and does not start", async () => {
    srv.refuse = "Strom can't queue clips yet (needs cue_next)."
    await setup()
    await loaded()
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(toastText()).toBe("Strom can't queue clips yet (needs cue_next)."))
    expect(playBtn().textContent).toContain('Play playlist')
  })
  it('Play sends the edits made before it first', async () => {
    channelStreams()
    await setup()
    await loaded()
    await vi.waitFor(() => expect(cks(rows()[0]!)).toHaveLength(4))
    fireEvent.click(cks(rows()[0]!)[0]!)
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(calls('PUT').length).toBe(1))
    const order = srv.calls.map((c) => `${c.method} ${c.path.split('?')[0]}`)
    expect(order).toEqual(['PATCH /playlists/p1', 'PUT /groups/g1/playback/playlist'])
  })
  it('marks the row the GET says plays (now style and marker), and the open chip gets the play icon', async () => {
    run({ index: 1 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(rows()[1]!.querySelector('svg')).not.toBeNull()
    expect(rows()[0]!.querySelector('.num')!.querySelector('svg')).toBeNull()
    expect(rows()[0]!.querySelector('.num')!.textContent).toBe('1')
    expect(rows()[1]!.querySelector('.num')!.classList.contains('playing')).toBe(true)
    expect(rows()[1]!.querySelector('.num')!.querySelector('svg')).not.toBeNull()
    expect(rows()[1]!.querySelector('.num')!.textContent).toBe('')
    expect(rows()[1]!.children).toHaveLength(3) // grip, picture (with the number and the progress bar), title and tracks lines
    expect(rows()[1]!.querySelector('.tw > .num')).not.toBeNull() // the number sits on the picture
    expect(rows()[1]!.querySelector('.tw > .prog')).not.toBeNull() // the progress bar runs along the picture
    expect(rows()[1]!.querySelector('.tag')).toBeNull() // no separate "now playing" tag
    expect(chip('Highlights').querySelector('svg')).not.toBeNull()
    expect(chip('Replays').querySelector('svg')).toBeNull()
  })
  it('the footer Left is coloured while the playlist plays and loses it when no entry plays (#65)', async () => {
    run({ index: 1 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(document.querySelector('.tfoot [data-k="left"]')!.classList.contains('on')).toBe(true)
    cleanup()
    srv.run = { running: false }
    await setup()
    await loaded()
    expect(nowRows()).toEqual([])
    expect(document.querySelector('.tfoot [data-k="left"]')!.classList.contains('on')).toBe(false)
  })
  it('a selected entry that does not play keeps sel, not now (#65)', async () => {
    run({ index: 1 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(rows()[1]!.classList.contains('sel')).toBe(false)
    expect(rows()[1]!.querySelector('.num')!.classList.contains('playing')).toBe(true) // the marker stays
  })
  it('a run of another playlist marks nothing here', async () => {
    run({ index: 2 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([2]))
    cleanup()
    run({ playlistId: 'p2', index: 0 })
    await setup(undefined, true)
    await loaded()
    await vi.waitFor(() => expect(chip('Replays').querySelector('svg')).not.toBeNull())
    expect(nowRows()).toEqual([])
  })
  it('Played is the entries before the one playing and Left the rest; a stopped or never-started run reads 00:00 played', async () => {
    await setup()
    await loaded()
    expect(times()).toEqual(['01:20', '00:00', '01:20'])
    cleanup()
    run({ index: 2 })
    await setup(undefined, true)
    await vi.waitFor(() => expect(times()).toEqual(['01:20', '01:10', '00:10']))
    cleanup()
    run({ running: false, state: 'stopped', index: 2 })
    await setup(undefined, true)
    await loaded()
    expect(times()).toEqual(['01:20', '00:00', '01:20'])
  })
  it('Played adds the playhead inside the playing entry, also paused or held, and falls back to whole entries without one', async () => {
    // Clip 1 is 5 s, Clip 2 is 65 s, Clip 3 is 10 s (Total 01:20): 10 s into Clip 2 is 15 s played.
    const head = (entryElapsedMs: number) => ({ entryElapsedMs, entryRemainingMs: 0, playlistRemainingMs: 0 })
    for (const [over, want] of [
      [{ playhead: head(10_000) }, ['01:20', '00:15', '01:05']],
      [{ state: 'paused', playhead: head(15_000) }, ['01:20', '00:20', '01:00']],
      [{ state: 'held', playhead: head(65_000) }, ['01:20', '01:10', '00:10']],
      [{ playhead: null }, ['01:20', '00:05', '01:15']],
      [{ playhead: head(999_000) }, ['01:20', '01:20', '00:00']], // clamped to Total
    ] as const) {
      cleanup()
      run({ ...over })
      await setup(undefined, true)
      await vi.waitFor(() => expect(times()).toEqual(want))
    }
  })
  it('the footer line has one segment per entry, flex = its ms, filled by what is played (#131)', async () => {
    run({ index: 1, playhead: { entryElapsedMs: 13_000, entryRemainingMs: 0, playlistRemainingMs: 0 } })
    await setup(undefined, true)
    await vi.waitFor(() => expect(times()).toEqual(['01:20', '00:18', '01:02']))
    const segs = [...document.querySelectorAll<HTMLElement>('.tfoot .tseg .s')]
    expect(segs.map((e) => parseInt(e.style.flex))).toEqual([5000, 65000, 10000])
    expect(segs.map((e) => e.querySelector<HTMLElement>('b')?.style.width)).toEqual(['100%', '20%', undefined])
    expect(document.querySelector('.times')).toBeNull()
  })
  it('a run that finished shows everything played and no now row', async () => {
    run({ running: false, state: 'finished', index: 2 })
    await setup()
    await vi.waitFor(() => expect(times()).toEqual(['01:20', '01:20', '00:00']))
    expect(nowRows()).toEqual([])
    expect(playBtn().textContent).toContain('Play playlist')
  })
})

describe('polling the run', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }))
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })
  it('reads once, then every second while a run goes, and the timer is cleared when it ends and on unmount', async () => {
    run({ index: 0 })
    const set = vi.spyOn(globalThis, 'setInterval')
    const clear = vi.spyOn(globalThis, 'clearInterval')
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    const mine = () => set.mock.results.filter((r, i) => set.mock.calls[i]![1] === 1000).map((r) => r.value)
    expect(mine().length).toBe(1)
    const base = srv.gets
    run({ index: 1 })
    await act(async () => void vi.advanceTimersByTime(1000))
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(srv.gets).toBeGreaterThan(base)
    srv.run = { running: false, state: 'finished', playlistId: 'p1', index: 2 }
    await act(async () => void vi.advanceTimersByTime(1000))
    await vi.waitFor(() => expect(playBtn().textContent).toContain('Play playlist'))
    const ended = srv.gets
    await act(async () => void vi.advanceTimersByTime(5000))
    expect(srv.gets).toBe(ended) // no run, no polling
    expect(clear.mock.calls.map((c) => c[0])).toContain(mine()[0])
  })
  it('stops asking when the tab goes away', async () => {
    run({ index: 0 })
    const set = vi.spyOn(globalThis, 'setInterval')
    const clear = vi.spyOn(globalThis, 'clearInterval')
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    const ids = set.mock.results.filter((_, i) => set.mock.calls[i]![1] === 1000).map((r) => r.value)
    expect(ids.length).toBe(1)
    cleanup()
    expect(clear.mock.calls.map((c) => c[0])).toContain(ids[0])
  })
  it('does not ask at all when there was no run', async () => {
    await setup()
    await loaded()
    expect(srv.gets).toBe(1)
    await act(async () => void vi.advanceTimersByTime(5000))
    expect(srv.gets).toBe(1)
  })
})

describe('a run and the rest of the page', () => {
  it('while the open playlist runs, deleting it is refused with the toast and nothing is deleted', async () => {
    run({ index: 0 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    fireEvent.contextMenu(chip('Highlights'))
    fireEvent.click(screen.getByText('Delete playlist'))
    expect(toastText()).toBe('"Highlights" is playing. Stop the playlist first.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls('DELETE')).toEqual([])
  })
  it('switching works once the run has stopped', async () => {
    run({ index: 0 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(playBtn().textContent).toContain('Play playlist'))
    fireEvent.click(chip('Replays'))
    expect(openChip()).toBe('Replays')
  })
  it('onPlaylistLeave leaves the run going: an edit never stops it (ADR-0016)', async () => {
    run({ index: 0 })
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    await prepare()
    const { result } = renderHook(() => usePlaylistCtl('g1'))
    await vi.waitFor(() => expect(result.current.isPlaying(result.current.open!)).toBe(true))
    await act(async () => result.current.hooks.onPlaylistLeave?.(result.current.playlists[0]!))
    expect(calls('DELETE')).toEqual([])
    expect(result.current.isPlaying(result.current.open!)).toBe(true)
  })
  it('the playing entry cannot be removed: nothing is sent and the run goes on', async () => {
    run({ index: 0 })
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    await prepare()
    const { result } = renderHook(() => usePlaylistCtl('g1'))
    await vi.waitFor(() => expect(result.current.now).toBe(0))
    await act(async () => result.current.removeEntry(0)) // the playing entry
    expect(calls('DELETE')).toEqual([])
    expect(calls('PATCH')).toEqual([])
  })
  it('taking out another entry, or Clear on a run, behave: other entry keeps the run, Clear ends it', async () => {
    run({ index: 0 })
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    await prepare()
    const { result } = renderHook(() => usePlaylistCtl('g1'))
    await vi.waitFor(() => expect(result.current.now).toBe(0))
    await act(async () => result.current.removeEntry(2))
    expect(calls('DELETE')).toEqual([])
    await act(async () => result.current.clear())
    expect(calls('DELETE').length).toBe(1)
  })
})

/** The store is one per module: read the fake server's data into it before a test builds the page, so no test sees the last one's. */
async function fresh() {
  const hook = renderHook(() => useData())
  await vi.waitFor(async () => {
    await loadLibrary()
    expect(hook.result.current.playlists.map((p) => `${p.id}:${p.name}:${p.items.length}`)).toEqual(srv.playlists.map((p) => `${p.id}:${p.name}:${p.items.length}`))
  })
  hook.unmount()
}
const prepare = async () => {
  await fresh()
  actions.clearStudioData() // forgets which playlist was open
  srv.calls = []
}

beforeEach(() => {
  srv.clips = [clipDoc(1, 5), clipDoc(2, 65), clipDoc(3, 10, 'cam-2')]
  srv.playlists = [plDoc('p1', 'Highlights', [item(1), item(2), item(3)]), plDoc('p2', 'Replays', [item(3)]), plDoc('px', 'Other group', [item(1)], 'g2')]
  srv.calls = []
  srv.fail = null
  srv.run = { running: false }
  srv.refuse = null
  srv.transport409 = false
  srv.gets = 0
  srv.exportRefuse = null
  srv.buckets = []
  resetDestinations()
  srv.streams = []
  downloads.length = 0
  exportPoll.ms = 1000
  program = 0
  localStorage.clear()
  resetOverlays()
})
afterEach(() => {
  cleanup()
  resetExports()
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
  delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
})

describe('skip box (#86)', () => {
  const box = (i: number) => rows()[i]!.querySelector<HTMLElement>('.skipbox')!
  const total = () => times()[0]
  it('every row has a box, on by default; a skipped row is dimmed, struck through and reads "skipped"', async () => {
    srv.playlists[0]!.items = [item(1), item(2, { enabled: false }), item(3)]
    await setup()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows().map((r) => box(rows().indexOf(r)).getAttribute('aria-checked'))).toEqual(['true', 'false', 'true'])
    expect(rows().map((r) => r.classList.contains('skipped'))).toEqual([false, true, false])
    expect(rows()[1]!.querySelector('.c')!.textContent).toContain('· skipped')
    expect(rows()[0]!.querySelector('.c')!.textContent).not.toContain('skipped')
    expect(box(1).querySelector('svg')).toBeNull()
    expect(box(0).querySelector('svg')).not.toBeNull()
  })
  it('clicking the box saves enabled for that entry only, and does not select the row', async () => {
    await setup()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(box(1))
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    const items = (calls('PATCH')[0]!.json as { items: Item[] }).items
    expect(items.map((i) => i.enabled)).toEqual([undefined, false, undefined]) // the fake API holds entries without the field: untouched ones go back as they came
    expect(items.map((i) => i.clipId)).toEqual(['clip:1', 'clip:2', 'clip:3'])
    expect(rows()[1]!.classList.contains('skipped')).toBe(true)
    fireEvent.click(box(1))
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
    expect((calls('PATCH')[1]!.json as { items: Item[] }).items.map((i) => i.enabled)).toEqual([undefined, true, undefined])
  })
  it('works while the playlist plays: it just saves, and the playing row stays playing', async () => {
    run({ index: 0 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    fireEvent.click(box(0))
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(calls('DELETE')).toHaveLength(0)
    expect(nowRows()).toEqual([0])
  })
  it('Total and Left leave out skipped entries', async () => {
    srv.playlists[0]!.items = [item(1), item(2, { enabled: false }), item(3)]
    await setup()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(total()).toBe('00:15')
    expect(times()[2]).toBe('00:15')
  })
  it('a new entry is enabled, the angle copy too', async () => {
    srv.playlists[1]!.items = []
    await setup()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    await actions.addItem('p2', 'clip:1')
    await actions.addItemAfter('p2', 0, 'clip:2')
    await vi.waitFor(() => expect(calls('PATCH').length).toBeGreaterThan(1))
    const last = (calls('PATCH').at(-1)!.json as { items: Item[] }).items
    expect(last.map((i) => i.enabled)).toEqual([true, true])
  })
})

describe('logic', () => {
  it('skipped entries are left out of Total, and Next steps over them', () => {
    const clips = [{ id: 'a', durationMs: 5000 }] as never[]
    const items = [{ clipId: 'a' }, { clipId: 'a', enabled: false }, { clipId: 'a', enabled: true }]
    expect(totalMs({ items } as never, clips)).toBe(10_000)
    expect(enabledFrom(items, 1)).toBe(2)
    expect(enabledFrom(items, 3)).toBeNull()
    expect(stepNext(0, 1, 3, items)).toBe(2)
    expect(stepNext(2, -1, 3, items)).toBe(0)
    expect(stepNext(2, 1, 3, items)).toBe(0)
    expect(stepNext(1, 1, 2, [{ enabled: false }, { enabled: false }])).toBe(1)
  })
  const clips = [{ id: 'a', durationMs: 5000 }, { id: 'b', durationMs: 65_000 }] as never[]
  it('sums the lengths and words the chip tooltip', () => {
    const p = { id: 'p', name: 'Show', groupId: 'g', items: [{ clipId: 'a' }, { clipId: 'b' }] } as never
    expect(totalMs(p, clips)).toBe(70_000)
    expect(chipTitle(p, clips)).toBe('Show · 2 clips · 01:10')
    expect(chipTitle({ ...(p as object), items: [{ clipId: 'a' }] } as never, clips)).toBe('Show · 1 clip · 00:05')
    expect(chipTitle({ ...(p as object), items: [] } as never, clips)).toBe('Show · 0 clips · 00:00')
  })
  it('an entry with no speed follows its clip; its own speed wins', () => {
    const cs = [{ id: 'a', durationMs: 2000, speed: 0.5 }] as never[]
    expect(entryMs({ clipId: 'a' }, cs)).toBe(4000)
    expect(entryMs({ clipId: 'a', speed: 0.25 }, cs)).toBe(8000)
    expect(entryMs({ clipId: 'a', speed: 1 }, cs)).toBe(2000)
    expect(effectiveSpeed({}, cs[0])).toBe(0.5)
    expect(effectiveSpeed({ speed: 1 }, cs[0])).toBe(1)
    expect(effectiveSpeed({}, undefined)).toBe(1)
    expect(totalMs({ items: [{ clipId: 'a' }, { clipId: 'a', speed: 1 }] } as never, cs)).toBe(6000)
  })
  it('counts each entry at its speed in Total and in Played', () => {
    const p = { items: [{ clipId: 'a', speed: 0.5 }, { clipId: 'b', speed: 1 }, { clipId: 'a', speed: 2 }] } as never
    expect(totalMs(p, clips)).toBe(10_000 + 65_000 + 2500)
    expect(playedMs([10_000, 65_000, 2500], 1, false, 4000)).toBe(14_000)
    expect(playedMs([10_000, 65_000, 2500], 1, false, null)).toBe(10_000)
    expect(playedMs([10_000, 65_000, 2500], null, false, 4000)).toBe(0)
    expect(playedMs([10_000, 65_000, 2500], null, true, 4000)).toBe(77_500)
  })
  it('steps Next with wrap-around, from "none" too, and not at all in an empty list', () => {
    expect(stepNext(0, 1, 3)).toBe(1)
    expect(stepNext(2, 1, 3)).toBe(0)
    expect(stepNext(0, -1, 3)).toBe(2)
    expect(stepNext(null, -1, 3)).toBe(2)
    expect(stepNext(null, 1, 3)).toBe(0)
    expect(stepNext(null, 1, 0)).toBeNull()
  })
  it('Next follows its entry through a move and a removal', () => {
    // [a b c d]: a is dropped above d -> [b c a d]
    expect(nextAfterMove(0, 0, 2, 4)).toBe(2)
    expect(nextAfterMove(1, 0, 2, 4)).toBe(0)
    expect(nextAfterMove(3, 0, 2, 4)).toBe(3)
    expect(nextAfterMove(null, 0, 2, 4)).toBeNull()
    expect(nextAfterRemove(2, 0, 3)).toBe(1)
    expect(nextAfterRemove(1, 1, 3)).toBe(1) // Next was taken out: the entry after it
    expect(nextAfterRemove(2, 2, 2)).toBeNull() // it was the last
  })
  it('reconciles Next with clips taken out from elsewhere, and leaves other changes alone', () => {
    expect(reconcileNext(['a', 'b', 'c'], ['a', 'c'], 2)).toBe(1)
    expect(reconcileNext(['a', 'b', 'c'], ['a', 'c'], 1)).toBe(1)
    expect(reconcileNext(['a', 'b'], ['a'], 1)).toBeNull()
    expect(reconcileNext(['a'], ['a', 'b'], 0)).toBe(0)
    expect(reconcileNext(['a', 'b'], ['a', 'b'], null)).toBeNull()
  })
})

describe('run logic', () => {
  it('finds the playing entry by its entryId, wherever a reorder put it; a backend with no entryId is read by index', () => {
    const items = [{ entryId: 'b' }, { entryId: 'a' }, { entryId: 'c' }]
    expect(playingIndex(items, { entryId: 'a', index: 0 })).toBe(1)
    expect(playingIndex(items, { entryId: 'gone', index: 0 })).toBeNull()
    expect(playingIndex(items, { entryId: null, index: null })).toBeNull()
    expect(playingIndex(items, { index: 2 })).toBe(2)
    expect(playingIndex(items, { index: 5 })).toBeNull()
  })
  it('marks only the rows above the playing one: played when seen as playing, else passed', () => {
    const seen = new Set(['a'])
    expect(passMark({ entryId: 'a' }, 0, 2, seen)).toBe('played')
    expect(passMark({ entryId: 'z' }, 1, 2, seen)).toBe('passed')
    expect(passMark({ entryId: 'a' }, 2, 2, seen)).toBeNull()
    expect(passMark({ entryId: 'a' }, 3, 2, seen)).toBeNull()
    expect(passMark({ entryId: 'a' }, 0, null, seen)).toBeNull()
    expect(passMark({}, 0, 1, seen)).toBe('passed')
  })
  it('sums the entries before the playing one', () => {
    expect(playedMs([5, 6, 7], 2, false)).toBe(11)
    expect(playedMs([5, 6, 7], null, false)).toBe(0)
    expect(playedMs([5, 6, 7], null, true)).toBe(18)
  })
})

describe('chips', () => {
  it('shows the group\'s playlists with name and count, the open one teal, and the tooltips', async () => {
    await setup()
    await loaded()
    expect(chips()).toEqual(['Highlights 3', 'Replays 1'])
    expect(openChip()).toBe('Highlights')
    expect(chip('Highlights').getAttribute('title')).toBe('Highlights · 3 clips · 01:20')
    expect(chip('Replays').getAttribute('title')).toBe('Replays · 1 clip · 00:10')
    expect(document.querySelector('.pltabs .pt.add')!.getAttribute('title')).toBe('New playlist')
    expect(document.querySelector('.pltabs .pt.more')!.getAttribute('title')).toBe('All playlists')
  })
  it('a click opens that playlist; clicking the open one does nothing; the choice is kept in this browser', async () => {
    await setup()
    await loaded()
    fireEvent.click(chip('Highlights'))
    expect(openChip()).toBe('Highlights')
    fireEvent.click(chip('Replays'))
    expect(openChip()).toBe('Replays')
    expect(rowNames()).toEqual(['Clip 3'])
    expect(JSON.parse(localStorage.getItem('open-replay-studio.v2')!).openPlaylists).toEqual({ g1: 'p2' })
    cleanup()
    await setup(undefined, true)
    await loaded()
    expect(openChip()).toBe('Replays') // still open when the page is built again
    expect(srv.calls).toEqual([]) // nothing about it goes to the server
  })
  it('opens the first playlist when the kept one is gone', async () => {
    actions.openPlaylist('g1', 'playlist:gone')
    await setup()
    await loaded()
    expect(openChip()).toBe('Highlights')
  })
  it('a group with no playlist gets one called "Playlist 1" with Auto-play on', async () => {
    srv.playlists = []
    await setup()
    await vi.waitFor(() => expect(calls('POST')).toHaveLength(1))
    expect(calls('POST')[0]).toMatchObject({ path: '/playlists', json: { name: 'Playlist 1', groupId: 'g1', autoPlay: true, items: [] } })
    await vi.waitFor(() => expect(chips()).toEqual(['Playlist 1 0']))
    expect(screen.getByText('The playlist is empty. Add clips from Clips.')).toBeTruthy()
  })
  it('a new replay starts with one empty playlist called "Playlist 1"', async () => {
    vi.spyOn(replaySetsApi, 'create').mockResolvedValue({ id: 'rs-9', name: 'Match', gateway: 'tams.test', selector: { kind: 'tags', tags: ['a=b'] }, cameras: {}, createdAt: '' })
    const id = await actions.createSet('Match', { kind: 'tags', tags: ['a=b'] })
    await vi.waitFor(() => expect(calls('POST').some((c) => c.path === '/playlists')).toBe(true))
    expect(calls('POST').find((c) => c.path === '/playlists')!.json).toMatchObject({ name: 'Playlist 1', groupId: id, autoPlay: true })
  })

  it('"+" asks for a name (selected, "Playlist 1"), Create makes it with Auto-play on, opens it and toasts', async () => {
    await setup()
    await loaded()
    fireEvent.click(document.querySelector('.pltabs .pt.add')!)
    const d = dialog()
    expect(within(d).getByText('New playlist', { selector: 'h3' })).toBeTruthy()
    const field = within(d).getByRole('textbox') as HTMLInputElement
    expect(field.value).toBe('Playlist 1')
    expect(within(d).getByText('Cancel')).toBeTruthy()
    fireEvent.change(field, { target: { value: 'Goals' } })
    press('Enter')
    expect(toastText()).toBe('Created "Goals"')
    expect(openChip()).toBe('Goals')
    await vi.waitFor(() => expect(calls('POST')[0]).toMatchObject({ path: '/playlists', json: { name: 'Goals', groupId: 'g1', autoPlay: true, items: [] } }))
  })
  it('"+" pre-fills the lowest free number of this replay, skipping a taken one', async () => {
    srv.playlists = [plDoc('p1', 'Playlist 1', []), plDoc('p3', 'Playlist 3', []), plDoc('px', 'Playlist 2', [], 'g2')]
    await setup()
    await loaded()
    fireEvent.click(document.querySelector('.pltabs .pt.add')!)
    expect((within(dialog()).getByRole('textbox') as HTMLInputElement).value).toBe('Playlist 2')
  })
  it('"+" with an empty field does nothing, and Cancel makes nothing', async () => {
    await setup()
    await loaded()
    fireEvent.click(document.querySelector('.pltabs .pt.add')!)
    fireEvent.change(within(dialog()).getByRole('textbox'), { target: { value: '  ' } })
    press('Enter')
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(srv.calls).toEqual([])
  })

  it('double-click renames through the dialog (Cancel and Save), with no toast', async () => {
    await setup()
    await loaded()
    fireEvent.doubleClick(chip('Replays'))
    const d = dialog()
    expect(within(d).getByText('Rename the playlist')).toBeTruthy()
    expect((within(d).getByRole('textbox') as HTMLInputElement).value).toBe('Replays')
    fireEvent.change(within(d).getByRole('textbox'), { target: { value: 'Slow-mo' } })
    fireEvent.click(within(d).getByText('Save'))
    expect(chips()).toEqual(['Highlights 3', 'Slow-mo 1'])
    await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/playlists/p2', json: { name: 'Slow-mo' } }]))
    expect(toastText()).toBe('')
  })
  it('right-click gives Rename "<name>" and a red Delete playlist', async () => {
    await setup()
    await loaded()
    fireEvent.contextMenu(chip('Replays'))
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['Rename "Replays"', 'Save a copy…', 'Delete playlist'])
    expect(items[2]!.className).toContain('danger')
    fireEvent.click(items[0]!)
    expect(within(dialog()).getByText('Rename the playlist')).toBeTruthy()
  })
  it('Delete asks with the exact texts, deletes on OK, keeps the clips and opens the first playlist', async () => {
    await setup()
    await loaded()
    fireEvent.click(chip('Replays'))
    fireEvent.contextMenu(chip('Replays'))
    fireEvent.click(screen.getByText('Delete playlist'))
    const d = dialog()
    expect(within(d).getByText('Delete the playlist "Replays"?')).toBeTruthy()
    expect(within(d).getByText('1 clip in it. The clips stay under Clips.')).toBeTruthy()
    expect(within(d).getByText('Delete').className).toContain('danger')
    fireEvent.click(within(d).getByText('Delete'))
    expect(toastText()).toBe('Playlist "Replays" deleted')
    expect(chips()).toEqual(['Highlights 3'])
    expect(openChip()).toBe('Highlights')
    await vi.waitFor(() => expect(calls('DELETE')).toEqual([{ method: 'DELETE', path: '/playlists/p2', json: undefined }]))
  })
  it('the last playlist cannot be deleted: toast, no dialog', async () => {
    srv.playlists = [plDoc('p1', 'Only', [])]
    await setup()
    await loaded()
    fireEvent.contextMenu(chip('Only'))
    fireEvent.click(screen.getByText('Delete playlist'))
    expect(toastText()).toBe("The last playlist can't be deleted")
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('switching while one plays out', () => {
  // The `isPlaying` option stands in for the run here; the real one is tested under "playing a playlist" below.
  it('opens another playlist while one plays, with no toast, and the playing one is the hook\'s `playing`', async () => {
    await prepare()
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    const { result } = renderHook(() => usePlaylistCtl('g1', { isPlaying: (p) => p.id === 'p1' }))
    await vi.waitFor(() => expect(result.current.open?.id).toBe('p1'))
    expect(result.current.playing?.id).toBe('p1')
    let opened = false
    act(() => void (opened = result.current.switchTo('p2')))
    expect(opened).toBe(true)
    expect(toastText()).toBe('')
    expect(result.current.open?.id).toBe('p2')
    expect(result.current.playing?.id).toBe('p1')
    expect(calls('DELETE')).toEqual([])
    act(() => void (opened = result.current.switchTo('p2')))
    expect(opened).toBe(false) // the same playlist: nothing to do
  })
  it('opening the playing playlist keeps its Next; opening another one starts at its first entry', async () => {
    await prepare()
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    const { result } = renderHook(() => usePlaylistCtl('g1', { isPlaying: (p) => p.id === 'p1' }))
    await vi.waitFor(() => expect(result.current.open?.id).toBe('p1'))
    act(() => result.current.setNext(2))
    act(() => void result.current.switchTo('p2'))
    act(() => void result.current.switchTo('p1'))
    expect(result.current.next).toBe(2)
    act(() => result.current.setNext(1))
    act(() => void result.current.switchTo('p2')) // p2 is not playing: it opens at its first entry
    expect(result.current.next).toBe(0)
  })
})

describe('another playlist open while one plays (#213)', () => {
  const strip = () => document.querySelector<HTMLElement>('.plnow')
  const marked = () => [...document.querySelectorAll<HTMLElement>('.pltabs .pt')].filter((b) => b.querySelector('.plmark')).map((b) => b.querySelector('span')!.textContent)
  /** A (Highlights) plays; B (Replays) is open. */
  async function aPlaysBIsOpen(entryScreen?: 'pgm' | 'prv') {
    run({ index: 1 })
    await setup(undefined, false, undefined, undefined, entryScreen)
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    fireEvent.click(chip('Replays'))
    expect(openChip()).toBe('Replays')
  }
  it('opens B with no toast; the tab row marks A, the strip names it with Show and Stop, and B shows no playing row or progress', async () => {
    await aPlaysBIsOpen()
    expect(toastText()).toBe('')
    expect(marked()).toEqual(['Highlights'])
    expect(strip()!.textContent).toContain('Playing: Highlights')
    expect([...strip()!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Show', 'Stop'])
    expect(nowRows()).toEqual([])
    expect(document.querySelector('.prow .prog.on, .prow .playing')).toBeNull()
    expect(playBtn().textContent).toContain('Play playlist') // B itself is not running
    expect(calls('DELETE')).toEqual([])
  })
  it('the marker follows the screen the run is on', async () => {
    await aPlaysBIsOpen('prv')
    expect(document.querySelector('.plmark')!.getAttribute('data-screen')).toBe('prv')
    expect(strip()!.getAttribute('data-screen')).toBe('prv')
  })
  it('no strip while the playing playlist is the open one', async () => {
    run({ index: 1 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(strip()).toBeNull()
    expect(marked()).toEqual(['Highlights'])
  })
  it('Show opens A again with its playing row intact and the strip goes', async () => {
    await aPlaysBIsOpen()
    fireEvent.click(strip()!.querySelector<HTMLElement>('[data-a="show"]')!)
    expect(openChip()).toBe('Highlights')
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(playBtn().textContent).toContain('Stop')
    expect(strip()).toBeNull()
    expect(calls('DELETE')).toEqual([])
  })
  it('Stop in the strip stops the run: the marker and the strip go', async () => {
    await aPlaysBIsOpen()
    fireEvent.click(strip()!.querySelector<HTMLElement>('[data-a="stop"]')!)
    await vi.waitFor(() => expect(strip()).toBeNull())
    expect(calls('DELETE')).toEqual([{ method: 'DELETE', path: '/groups/g1/playback/playlist?player=a', json: undefined }])
    expect(marked()).toEqual([])
    expect(openChip()).toBe('Replays')
  })
  it('the marker and the strip go when the run ends by itself', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await aPlaysBIsOpen()
      srv.run = { running: false, state: 'finished', playlistId: 'p1', index: 3 }
      await act(async () => void vi.advanceTimersByTime(1000))
      await vi.waitFor(() => expect(strip()).toBeNull())
      expect(marked()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
  it('Cue and Play on B are refused with the toast, and nothing is sent', async () => {
    await aPlaysBIsOpen()
    fireEvent.click(document.querySelector<HTMLElement>('#cuePl')!)
    expect(toastText()).toBe('"Highlights" is playing. Stop it first.')
    resetOverlays()
    fireEvent.click(playBtn())
    expect(toastText()).toBe('"Highlights" is playing. Stop it first.')
    await Promise.resolve()
    expect(calls('PUT')).toEqual([])
    expect(calls('DELETE')).toEqual([])
  })
  it('B can be edited: remove an entry, speed, rename; A keeps playing', async () => {
    srv.playlists = [plDoc('p1', 'Highlights', [item(1), item(2), item(3)]), plDoc('p2', 'Replays', [item(1), item(2)]), plDoc('px', 'Other group', [item(1)], 'g2')]
    await aPlaysBIsOpen()
    fireEvent.click(screen.getByLabelText('Speed of Clip 1'))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /50%/ }))
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(calls('PATCH')[0]!.path).toBe('/playlists/p2')
    removeItem(1)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
    expect((calls('PATCH')[1]!.json as { items: Item[] }).items).toHaveLength(1)
    expect(calls('DELETE')).toEqual([])
    expect(strip()!.textContent).toContain('Playing: Highlights')
  })
  it('deleting A is refused with its message and deleting B works', async () => {
    await aPlaysBIsOpen()
    fireEvent.contextMenu(chip('Highlights'))
    fireEvent.click(screen.getByText('Delete playlist'))
    expect(toastText()).toBe('"Highlights" is playing. Stop the playlist first.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls('DELETE')).toEqual([])
    fireEvent.contextMenu(chip('Replays'))
    fireEvent.click(screen.getByText('Delete playlist'))
    fireEvent.click(within(dialog()).getByText('Delete'))
    await vi.waitFor(() => expect(calls('DELETE')).toEqual([{ method: 'DELETE', path: '/playlists/p2', json: undefined }]))
  })
  it('the All playlists list marks the playing one and opens another without a refusal', async () => {
    run({ index: 1 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    fireEvent.click(document.querySelector<HTMLElement>('.pltabs .pt.more')!)
    const rows = [...document.querySelectorAll<HTMLElement>('.mlist .mrow')]
    expect(rows.filter((r) => r.querySelector('.plmark')).map((r) => r.querySelector('.mn')!.textContent)).toEqual(['Highlights'])
    fireEvent.click(rows.find((r) => r.querySelector('.mn')!.textContent === 'Replays')!)
    expect(toastText()).toBe('Opened "Replays"')
    expect(openChip()).toBe('Replays')
  })
})

describe('Playlists box', () => {
  // jsdom lays nothing out: the chip row is 10 px per child and holds `cap` of them.
  let cap = 100
  const stubSizes = () => {
    const visible = (el: HTMLElement) => [...el.children].filter((c) => (c as HTMLElement).style.display !== 'none').length
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('pltabs') ? visible(this) * 10 : 0 } })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('pltabs') ? cap * 10 : 0 } })
  }
  beforeEach(() => {
    cap = 100
    stubSizes()
    srv.playlists = [plDoc('p1', 'One', [item(1)]), plDoc('p2', 'Two', [item(1), item(2)]), plDoc('p3', 'Three', []), plDoc('p4', 'Four', [])]
  })
  const more = () => document.querySelector<HTMLElement>('.pltabs .pt.more')!

  it('hides chips from the end behind "+ More (n)" and never the open one', async () => {
    cap = 4 // the + More chip, the "+" chip and two playlist chips
    await setup()
    await vi.waitFor(() => expect(more().textContent).toBe('+ More (2)'))
    expect(chips()).toEqual(['One 1', 'Two 2'])
    fireEvent.click(chip('Two'))
    actions.openPlaylist('g1', 'p4')
    cleanup()
    await setup(undefined, true)
    await vi.waitFor(() => expect(more().textContent).toBe('+ More (2)'))
    expect(openChip()).toBe('Four')
    expect(chips()).toContain('Four 0')
  })
  it('lists every playlist with its size; the open one is marked; a click opens it, closes the box and toasts', async () => {
    cap = 4
    await setup()
    await vi.waitFor(() => expect(more().textContent).toBe('+ More (2)'))
    fireEvent.click(more())
    const box = dialog()
    expect(within(box).getByText('Playlists')).toBeTruthy()
    expect(within(box).getByText('Click one to open it under the Playlist tab.')).toBeTruthy()
    const mrows = [...box.querySelectorAll('.mrow')]
    expect(mrows.map((r) => r.textContent)).toEqual(['One1 clip · 00:05', 'Two2 clips · 01:10', 'Three0 clips · 00:00', 'Four0 clips · 00:00'])
    expect(mrows[0]!.className).toContain('cur')
    fireEvent.click(within(box).getByText('Four'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(openChip()).toBe('Four')
    expect(toastText()).toBe('Opened "Four"')
  })
  it('the bin turns into "Delete?", a second click deletes with no dialog; if it was open the first one opens', async () => {
    cap = 4
    await setup()
    await vi.waitFor(() => expect(more().textContent).toBe('+ More (2)'))
    actions.openPlaylist('g1', 'p3')
    fireEvent.click(more())
    const row = () => document.querySelector<HTMLElement>('.mrow[data-pl="p3"]')!
    const bin = () => row().querySelector('button')!
    expect(bin().getAttribute('title')).toBe('Delete this playlist')
    fireEvent.click(bin())
    expect(bin().textContent).toBe('Delete?')
    expect(srv.calls).toEqual([])
    fireEvent.click(bin())
    expect(document.querySelector('.mrow[data-pl="p3"]')).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy() // the box stays open
    await vi.waitFor(() => expect(calls('DELETE')).toEqual([{ method: 'DELETE', path: '/playlists/p3', json: undefined }]))
    expect(openChip()).toBe('One')
  })
  it('closes with Close, Esc and a click outside; no bin when there is one playlist', async () => {
    cap = 4
    await setup()
    await vi.waitFor(() => expect(more().textContent).toBe('+ More (2)'))
    fireEvent.click(more())
    fireEvent.click(screen.getByText('Close'))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(more())
    press('Escape')
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(more())
    fireEvent.click(screen.getByRole('dialog').parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('the right-click menu works on a row of the box', async () => {
    cap = 4
    await setup()
    await vi.waitFor(() => expect(more().textContent).toBe('+ More (2)'))
    fireEvent.click(more())
    fireEvent.contextMenu(document.querySelector('.mrow[data-pl="p2"]')!)
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Rename "Two"', 'Save a copy…', 'Delete playlist'])
  })
})

describe('Auto-play', () => {
  it('the switch and its label toggle the open playlist, stored per playlist', async () => {
    srv.playlists = [plDoc('p1', 'A', [], 'g1', true), plDoc('p2', 'B', [], 'g1', false)]
    await setup()
    await loaded()
    const sw = screen.getByRole('switch')
    expect(sw.getAttribute('title')).toBe('Play the next clip automatically')
    expect(sw.className).toContain('on')
    fireEvent.click(sw)
    expect(sw.className).not.toContain('on')
    fireEvent.click(screen.getByText('Auto-play')) // the label is the switch too
    expect(sw.className).toContain('on')
    await vi.waitFor(() => expect(calls('PATCH').map((c) => c.json)).toEqual([{ autoPlay: false }, { autoPlay: true }]))
    fireEvent.click(chip('B'))
    expect(screen.getByRole('switch').className).not.toContain('on')
  })
})

describe('At end (#214)', () => {
  const endSel = () => screen.getByLabelText('At end') as HTMLSelectElement
  it('sits next to Auto-play, offers the three actions and shows the open playlist\'s own value; switching shows the other one\'s', async () => {
    srv.playlists = [{ ...plDoc('p1', 'A'), endAction: 'loop' }, { ...plDoc('p2', 'B'), endAction: 'live' }]
    await setup()
    await loaded()
    expect([...endSel().options].map((o) => o.textContent)).toEqual(['Hold last frame', 'Back to live', 'Loop'])
    expect(endSel().closest('.plbar')).toBe(screen.getByRole('switch').closest('.plbar'))
    expect(endSel().value).toBe('loop')
    fireEvent.click(chip('B'))
    expect(endSel().value).toBe('live')
    fireEvent.click(chip('A'))
    expect(endSel().value).toBe('loop')
  })
  it('a change is saved on the playlist, never in the browser setting, and sends no replay command', async () => {
    srv.playlists = [plDoc('p1', 'A'), plDoc('p2', 'B')]
    const { send } = await setup()
    await loaded()
    fireEvent.change(endSel(), { target: { value: 'loop' } })
    await vi.waitFor(() => expect(calls('PATCH').map((c) => [c.path, c.json])).toEqual([['/playlists/p1', { endAction: 'loop' }]]))
    expect(send).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem('open-replay-studio.v2') ?? '{}').settings?.clipEndAction).toBeUndefined()
    fireEvent.click(chip('B'))
    expect(endSel().value).toBe('freeze') // B keeps its own
  })
  it('while the playlist runs a change is saved the same way: the server passes it to the run at once (ADR-0016)', async () => {
    run({ index: 0 })
    const { send } = await setup()
    await loaded()
    await vi.waitFor(() => expect(playBtn().textContent).toContain('Stop'))
    fireEvent.change(endSel(), { target: { value: 'live' } })
    await vi.waitFor(() => expect(calls('PATCH').map((c) => c.json)).toEqual([{ endAction: 'live' }]))
    expect(send).not.toHaveBeenCalled()
    expect(endSel().value).toBe('live')
  })
})

describe('rows', () => {
  it('lists the entries with number, camera, length and the exact tooltips, and the column headings', async () => {
    srv.playlists[0]!.items = [item(1), item(3, { streamId: 'cam-1' }), item(2)]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect([...document.querySelectorAll('.thead > span')].map((s) => s.textContent)).toEqual(['', '#', '', 'Clip', 'Length', 'Audio', '', ''])
    expect(rows().map((r) => [r.querySelector('.num')!.textContent, r.querySelector('.n')!.textContent, r.querySelector('.c')!.textContent, r.querySelector('.mono')!.textContent])).toEqual([
      ['1', 'Clip 1', 'Camera 1▾', '00:05'],
      ['2', 'Clip 3', 'Camera 1▾', '00:10'], // the entry's own camera wins over the clip's (cam-2)
      ['3', 'Clip 2', 'Camera 1▾', '01:05'],
    ])
    expect(rows()[0]!.querySelector('.n')!.getAttribute('title')).toBe('Double-click to rename')
    expect(rows()[0]!.querySelector('.more')).toBeNull() // no three-dot menu (#183): the bin is the one way to remove an entry
    expect(screen.queryByRole('button', { name: /^More for/ })).toBeNull()
    expect(rows()[0]!.querySelector('[data-icon="grip"]')).toBeTruthy()
    expect(rows()[0]!.querySelectorAll('.trks > .ck')).toHaveLength(0) // no channels known (the camera has one, or is not read): no selector (ADR-0022)
    expect(rows()[0]!.querySelector('.c .angbtn')!.getAttribute('title')).toBe('Camera 1: pick the angle')
    expect(rows()[0]!.querySelector('.c .nm')!.getAttribute('title')).toBe('Camera 1')
    expect(times()).toEqual(['01:20', '00:00', '01:20']) // Total, Played (no run), Left
  })
  it('a clip without an entry camera shows its own camera', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows()[2]!.querySelector('.c')!.textContent).toBe('Camera 2▾')
  })
  it('an entry whose camera is not in the group shows Unknown camera, with the ID in the title', async () => {
    srv.playlists[0]!.items = [item(1, { streamId: 'cam-gone' }), item(2)]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    const c = rows()[0]!.querySelector<HTMLElement>('.c .nm')!
    expect(c.textContent).toBe('Unknown camera')
    expect(c.title).toBe('cam-gone')
    expect(rows()[1]!.querySelector<HTMLElement>('.c .nm')!.title).toBe('Camera 1')
  })
  const states = (row: HTMLElement) => cks(row).map((b) => b.getAttribute('aria-checked'))
  const lastItems = () => (calls('PATCH').at(-1)!.json as { items: Item[] }).items
  it('the strip has one button per channel of the entry\'s camera, labelled, on for an entry with no list (all) and hidden for one channel', async () => {
    channelStreams()
    await setup()
    await loaded()
    await vi.waitFor(() => expect(cks(rows()[0]!)).toHaveLength(4))
    expect(cks(rows()[0]!).map((b) => [b.textContent, b.getAttribute('role'), b.getAttribute('aria-label'), b.getAttribute('aria-checked'), b.title, b.disabled])).toEqual([
      ['Main', 'checkbox', 'Channel Main', 'true', 'Audio channel Main', false],
      ['Commentary', 'checkbox', 'Channel Commentary', 'true', 'Audio channel Commentary', false],
      ['3', 'checkbox', 'Channel 3', 'true', 'Audio channel 3', false], // no label: the number
      ['Crowd', 'checkbox', 'Channel Crowd', 'true', 'Audio channel Crowd', false],
    ])
    expect(cks(rows()[2]!)).toHaveLength(0) // clip 3 is from cam-2, which has one channel
  })
  it('a click toggles one channel of one entry and sends the list; the old audio flag is not sent again', async () => {
    channelStreams()
    await setup()
    await loaded()
    await vi.waitFor(() => expect(cks(rows()[1]!)).toHaveLength(4))
    fireEvent.click(cks(rows()[1]!)[1]!)
    expect(states(rows()[1]!)).toEqual(['true', 'false', 'true', 'true'])
    expect(states(rows()[0]!)).toEqual(['true', 'true', 'true', 'true'])
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(lastItems().map((i) => i.audioChannels)).toEqual([undefined, [0, 2, 3], undefined])
    expect(lastItems()[1]).not.toHaveProperty('audio')
    fireEvent.click(cks(rows()[1]!)[1]!)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
    expect(lastItems()[1]!.audioChannels).toEqual([0, 1, 2, 3])
  })
  it('every channel can be turned off: the empty list is sent and the entry is silent', async () => {
    channelStreams()
    srv.playlists[0]!.items = [item(1, { audio: undefined, audioChannels: [2] }), item(2), item(3)]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(cks(rows()[0]!)).toHaveLength(4))
    expect(states(rows()[0]!)).toEqual(['false', 'false', 'true', 'false'])
    fireEvent.click(cks(rows()[0]!)[2]!)
    expect(states(rows()[0]!)).toEqual(['false', 'false', 'false', 'false'])
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(lastItems()[0]!.audioChannels).toEqual([])
    fireEvent.click(cks(rows()[0]!)[3]!)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
    expect(lastItems()[0]!.audioChannels).toEqual([3])
  })
  it('an old entry with audio false shows every channel off, and its flag goes when a channel is turned on', async () => {
    channelStreams()
    srv.playlists[0]!.items = [item(1, { audio: false }), item(2), item(3)]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(cks(rows()[0]!)).toHaveLength(4))
    expect(states(rows()[0]!)).toEqual(['false', 'false', 'false', 'false'])
    fireEvent.click(cks(rows()[0]!)[0]!)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(lastItems()[0]).toMatchObject({ audioChannels: [0] })
    expect(lastItems()[0]).not.toHaveProperty('audio')
  })
  const speedBtn = (row: HTMLElement) => row.querySelector<HTMLElement>('.spmbtn')!
  const pickSpeed = (row: HTMLElement, text: string) => {
    fireEvent.click(speedBtn(row))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Speed' })).getByText(text))
  }
  it('shows the entry\'s effective speed after the name: its own, else its clip\'s, muted at 100 % and amber otherwise', async () => {
    srv.clips[1]!.speed = 0.25
    srv.playlists[0]!.items = [item(1, { speed: 0.5 }), item(2, { speed: undefined }), item(3, { speed: undefined })]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    const [a, b, c] = rows().map(speedBtn)
    expect([a!.textContent, b!.textContent, c!.textContent]).toEqual(['50% ⌄', '25% ⌄', '100% ⌄'])
    expect([a!.className, b!.className, c!.className].map((x) => /changed|muted/.exec(x)![0])).toEqual(['changed', 'changed', 'muted'])
    // the name comes first, the speed right after it
    expect(rows()[0]!.querySelector('.tline')!.firstElementChild!.className).toBe('n')
  })
  it('the menu lists 100%, 50% and 25% with a tick on the current one; Escape and a click outside close it with no change', async () => {
    srv.playlists[0]!.items = [item(1, { speed: 0.5 })]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    fireEvent.click(speedBtn(rows()[0]!))
    const menu = screen.getByRole('menu', { name: 'Speed' })
    expect([...menu.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['100%', '✓50%', '25%'])
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Speed' })).toBeNull()
    fireEvent.click(speedBtn(rows()[0]!))
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu', { name: 'Speed' })).toBeNull()
    expect(calls('PATCH')).toHaveLength(0)
    expect(speedBtn(rows()[0]!).textContent).toBe('50% ⌄')
  })
  it('a speed picked on an entry saves only the playlist, with that entry\'s own speed, also when it equals the clip\'s', async () => {
    srv.playlists[0]!.items = [item(1, { speed: undefined }), item(2, { speed: undefined })]
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    pickSpeed(rows()[0]!, '100%') // the clip's own speed is 100 %: still stored on the entry
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(calls('PATCH')[0]).toMatchObject({ path: '/playlists/p1' })
    const items = (calls('PATCH')[0]!.json as { items: Item[] }).items
    expect(items[0]!.speed).toBe(1)
    expect(items[1]).not.toHaveProperty('speed')
    pickSpeed(rows()[1]!, '50%')
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
    expect(calls('PATCH').every((c) => c.path === '/playlists/p1')).toBe(true)
    expect(calls('PATCH')[1]!.json).toMatchObject({ items: [{ speed: 1 }, { speed: 0.5 }] })
  })
  it('the row\'s length and Total use the effective speed', async () => {
    srv.playlists[0]!.items = [item(1, { speed: 0.5 }), item(2, { speed: undefined })]
    srv.clips[1]!.speed = 0.5
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows().map((r) => r.querySelector('.mono')!.textContent)).toEqual(['00:10', '02:10'])
    expect(document.body.textContent).toContain('Total02:20')
  })
  it('a speed picked on a clip in the Clips tab saves the clip and not a playlist', async () => {
    await setup()
    await loaded()
    fireEvent.click(screen.getByText('Clips'))
    const row = await vi.waitFor(() => {
      const r = document.querySelector<HTMLElement>('.crow')
      expect(r).toBeTruthy()
      return r!
    })
    const name = row.querySelector('.n')!.textContent
    expect(speedBtn(row).textContent).toBe('100% ⌄')
    pickSpeed(row, '25%')
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(calls('PATCH')[0]!.path).toMatch(/^\/clips\//)
    expect(calls('PATCH')[0]!.json).toEqual({ speed: 0.25 })
    const again = [...document.querySelectorAll<HTMLElement>('.crow')].find((r) => r.querySelector('.n')!.textContent === name)!
    expect(speedBtn(again).textContent).toBe('25% ⌄')
    expect(speedBtn(again).className).toMatch(/changed/)
  })
  it('a new entry added from the + box has no list yet (the server fills in all channels) and no speed of its own (it follows its clip)', async () => {
    srv.playlists[0]!.items = []
    await setup()
    await loaded()
    actions.addItem('p1', 'clip:2')
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(calls('PATCH')[0]!.json).toEqual({ items: [{ clipId: 'clip:2', enabled: true }] })
    expect(srv.clips[1]).not.toHaveProperty('audio')
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
  })
  it('the bin on a row removes it on the second click, with no dialog and only that entry; Undo puts it back in place', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    const bin = rows()[1]!.querySelector<HTMLButtonElement>('.bin')!
    expect(bin.title).toBe('Remove from playlist')
    expect(bin.getAttribute('aria-label')).toBe('Remove Clip 2 from the playlist')
    fireEvent.click(bin)
    expect(bin.classList.contains('armed')).toBe(true)
    expect(bin.textContent).toBe('Delete')
    expect(bin.getAttribute('aria-label')).toBe('Remove Clip 2')
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    expect(calls('PATCH')).toHaveLength(0)
    fireEvent.click(bin)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(rowNames()).toEqual(['Clip 1', 'Clip 3'])
    expect(screen.getByText('Clip 2 removed')).toBeTruthy()
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect((calls('PATCH')[0]!.json as { items: Item[] }).items.map((i) => i.clipId)).toEqual(['clip:1', 'clip:3'])
    expect(srv.clips).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
  })
  it('an armed bin disarms after 3 s, on a click elsewhere and on Esc; only one row is armed at a time', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    const binOf = (i: number) => rows()[i]!.querySelector<HTMLButtonElement>('.bin')!
    const isArmed = (i: number) => binOf(i).classList.contains('armed')
    fireEvent.click(binOf(0))
    fireEvent.click(binOf(1))
    expect([isArmed(0), isArmed(1)]).toEqual([false, true])
    fireEvent.mouseDown(document.body)
    expect(isArmed(1)).toBe(false)
    fireEvent.click(binOf(1))
    expect(isArmed(1)).toBe(true)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(isArmed(1)).toBe(false)
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    vi.useFakeTimers()
    try {
      fireEvent.click(binOf(1))
      expect(isArmed(1)).toBe(true)
      act(() => void vi.advanceTimersByTime(3000))
      expect(isArmed(1)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    expect(calls('PATCH')).toHaveLength(0)
  })
  it('double-click on the name renames the clip in place: Enter saves with the toast, Esc cancels; the row is not draggable meanwhile', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows()[0]!.getAttribute('draggable')).toBe('true')
    fireEvent.doubleClick(rows()[0]!.querySelector('.n')!)
    expect(rows()[0]!.getAttribute('draggable')).toBe('false')
    const field = screen.getByLabelText('Clip name')
    fireEvent.change(field, { target: { value: 'Header' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await vi.waitFor(() => expect(toastText()).toBe('Renamed to Header'))
    await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/clips/clip%3A1', json: { name: 'Header' } }]))
    expect(rowNames()[0]).toBe('Header')
    fireEvent.doubleClick(rows()[0]!.querySelector('.n')!)
    fireEvent.keyDown(screen.getByLabelText('Clip name'), { key: 'Escape' })
    expect(rowNames()[0]).toBe('Header')
    expect(calls('PATCH')).toHaveLength(1)
  })
  it('a single click or double-click on a row (not the name) sends nothing, without a PRV', async () => {
    const { send } = await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(rows()[0]!)
    fireEvent.doubleClick(rows()[0]!) // no PRV here: nothing to load
    expect(send).not.toHaveBeenCalled()
    expect(srv.calls).toEqual([])
  })
  it('shows the empty text, 00:00 totals for an empty playlist', async () => {
    srv.playlists[0]!.items = []
    await setup()
    await loaded()
    expect(screen.getByText('The playlist is empty. Add clips from Clips.')).toBeTruthy()
    expect(times()).toEqual(['00:00', '00:00', '00:00'])
  })
})

describe('drag and drop', () => {
  const dt = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '' } })
  const drag = (from: number, onto: number) => {
    fireEvent.dragStart(rows()[from]!, dt())
    fireEvent.dragOver(rows()[onto]!, dt())
  }
  beforeEach(() => {
    srv.playlists[0]!.items = [item(1), item(2), item(3)]
  })

  it('shows the teal drop border on the row it is over, and drops the entry just above it', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    drag(0, 2)
    expect(rows()[2]!.className).toContain('drop')
    expect(rows()[1]!.className).not.toContain('drop')
    fireEvent.drop(rows()[2]!, dt())
    expect(rowNames()).toEqual(['Clip 2', 'Clip 1', 'Clip 3']) // above the target, not on it
    expect(document.querySelector('.drop')).toBeNull()
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect((calls('PATCH')[0]!.json as { items: Item[] }).items.map((i) => i.clipId)).toEqual(['clip:2', 'clip:1', 'clip:3'])
  })
  it('dragging up lands above the target too', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    drag(2, 0)
    fireEvent.drop(rows()[0]!, dt())
    expect(rowNames()).toEqual(['Clip 3', 'Clip 1', 'Clip 2'])
  })
  it('dropping on its own place changes nothing and sends nothing', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    drag(1, 1)
    expect(document.querySelector('.drop')).toBeNull()
    fireEvent.drop(rows()[1]!, dt())
    drag(0, 1) // just above entry 2 is where entry 1 already is
    fireEvent.drop(rows()[1]!, dt())
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    expect(srv.calls).toEqual([])
  })
  it('the drop border goes away when the drag ends without a drop', async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    drag(0, 1)
    fireEvent.dragEnd(rows()[0]!)
    expect(document.querySelector('.drop')).toBeNull()
  })
})

describe('the compact view (#281)', () => {
  const chipBtn = () => document.querySelector<HTMLButtonElement>('#compactPlaylist')!
  const dt = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '' } })
  const ready = async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
  }
  beforeEach(() => {
    channelStreams()
    srv.playlists[0]!.items = [item(1), item(2), item(3)]
  })

  it('is expanded by default, with the Compact chip at the end of the playlist bar', async () => {
    await ready()
    expect(chipBtn().textContent).toBe('Compact')
    expect(chipBtn().title).toBe('Compact: one line per entry')
    expect(chipBtn().getAttribute('aria-pressed')).toBe('false')
    expect(chipBtn().className).toBe('pt')
    expect(chipBtn().parentElement!.className).toBe('plbar')
    expect(chipBtn().parentElement!.lastElementChild).toBe(chipBtn())
    expect(rows().some((r) => r.classList.contains('compact'))).toBe(false)
  })
  it('the chip switches every entry to compact and back, with aria-pressed', async () => {
    await ready()
    fireEvent.click(chipBtn())
    expect(rows().every((r) => r.classList.contains('compact'))).toBe(true)
    expect(chipBtn().getAttribute('aria-pressed')).toBe('true')
    expect(chipBtn().className).toBe('pt on')
    expect(chipBtn().textContent).toBe('Expand')
    expect(chipBtn().title).toBe('Expand: show each entry with its full picture')
    fireEvent.click(chipBtn())
    expect(rows().some((r) => r.classList.contains('compact'))).toBe(false)
    expect(chipBtn().getAttribute('aria-pressed')).toBe('false')
  })
  it('a compact entry has the track buttons on its one line, without the label, and they work', async () => {
    await ready()
    await vi.waitFor(() => expect(cks(rows()[0]!)).toHaveLength(4))
    expect(rows()[0]!.querySelector('.pv .pvl')!.textContent).toBe('Tracks')
    fireEvent.click(chipBtn())
    expect(document.querySelector('.prow .pv, .prow .pvl')).toBeNull()
    expect(rows()[0]!.querySelectorAll('.tline .ctracks .ck')).toHaveLength(4)
    expect(rows()[2]!.querySelector('.ctracks')).toBeNull() // cam-2 has one track
    fireEvent.click(cks(rows()[0]!)[1]!)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
  })
  it('keeps the choice under its own key, apart from the Clips tab', async () => {
    localStorage.setItem('open-replay.replay.clipsCompact', '1')
    await ready()
    expect(chipBtn().getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(chipBtn())
    expect(localStorage.getItem('open-replay.replay.playlistCompact')).toBe('1')
    fireEvent.click(chipBtn())
    expect(localStorage.getItem('open-replay.replay.clipsCompact')).toBe('1')
    expect(loadPlaylistCompact()).toBe(false)
  })
  it('reads the kept choice on mount', async () => {
    localStorage.setItem('open-replay.replay.playlistCompact', '1')
    await ready()
    expect(chipBtn().getAttribute('aria-pressed')).toBe('true')
    expect(rows().every((r) => r.classList.contains('compact'))).toBe(true)
  })
  it('a compact entry still reorders by drag', async () => {
    await ready()
    fireEvent.click(chipBtn())
    fireEvent.dragStart(rows()[0]!, dt())
    fireEvent.dragOver(rows()[2]!, dt())
    fireEvent.drop(rows()[2]!, dt())
    expect(rowNames()).toEqual(['Clip 2', 'Clip 1', 'Clip 3'])
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
  })
})

describe('Next entry', () => {
  const dt = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '' } })
  const drag = (from: number, onto: number) => {
    fireEvent.dragStart(rows()[from]!, dt())
    fireEvent.dragOver(rows()[onto]!, dt())
  }
  const selRows = () => rows().flatMap((r, i) => (r.classList.contains('sel') ? [i] : []))
  /** The tab with the real controller in view (the click test's Host), on Highlights [Clip 1, Clip 2, Clip 3]. */
  const mountCtl = async () => {
    await prepare()
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    const { client } = fakeReplayClient()
    let ctl!: ReturnType<typeof usePlaylistCtl>
    const Host = () => {
      const clipping = useClipping('g1', client, () => 'cam-1')
      const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
      ctl = usePlaylistCtl('g1')
      return <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={(id) => cameras[id]} cameras={cameraChoices} card={card} playlist={ctl} />
    }
    localStorage.setItem('open-replay.replay.sideTab', 'playlist')
    render(<Host />)
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    return { ctl: () => ctl }
  }
  it('clicking a playlist entry selects it (the row is highlighted and the controller points at it; no Next bar is drawn)', async () => {
    await prepare()
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    const { client } = fakeReplayClient()
    let ctl!: ReturnType<typeof usePlaylistCtl>
    const Host = () => {
      const clipping = useClipping('g1', client, () => 'cam-1')
      const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
      ctl = usePlaylistCtl('g1')
      return <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={(id) => cameras[id]} cameras={cameraChoices} card={card} playlist={ctl} />
    }
    localStorage.setItem('open-replay.replay.sideTab', 'playlist')
    render(<Host />)
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(ctl.next).toBe(0)
    fireEvent.click(rows()[2]!.querySelector('.thumb')!)
    expect(ctl.next).toBe(2)
    expect(rows()[2]!.classList.contains('sel')).toBe(true)
    fireEvent.click(rows()[1]!)
    expect(ctl.next).toBe(1)
    expect(rows()[1]!.classList.contains('sel')).toBe(true)
    expect(rows()[2]!.classList.contains('sel')).toBe(false)
    expect(document.querySelector('.nextl')).toBeNull()
  })
  it('after a drag the selected row follows its clip, and Next with it', async () => {
    const { ctl } = await mountCtl()
    fireEvent.click(rows()[1]!) // Clip 2
    expect(selRows()).toEqual([1])
    drag(2, 0) // [3 1 2]
    fireEvent.drop(rows()[0]!, dt())
    expect(rowNames()).toEqual(['Clip 3', 'Clip 1', 'Clip 2'])
    expect(selRows()).toEqual([2])
    expect(ctl().next).toBe(2)
    drag(1, 2) // 1 dropped above 2: where it already is, no change
    fireEvent.drop(rows()[2]!, dt())
    expect(rowNames()).toEqual(['Clip 3', 'Clip 1', 'Clip 2'])
    expect(selRows()).toEqual([2])
    expect(ctl().next).toBe(2)
  })
  it('taking out a row before the selected one keeps the selection on the same clip', async () => {
    const { ctl } = await mountCtl()
    fireEvent.click(rows()[2]!) // Clip 3
    removeItem(0)
    expect(rowNames()).toEqual(['Clip 2', 'Clip 3'])
    expect(selRows()).toEqual([1])
    expect(ctl().next).toBe(1)
  })
  it('taking out the selected row clears the selection and moves Next to the entry after it; after the last Next is empty', async () => {
    const { ctl } = await mountCtl()
    fireEvent.click(rows()[1]!) // Clip 2
    removeItem(1)
    expect(rowNames()).toEqual(['Clip 1', 'Clip 3'])
    expect(selRows()).toEqual([]) // the highlight goes with the row
    expect(ctl().next).toBe(1) // Clip 3
    fireEvent.click(rows()[1]!)
    removeItem(1)
    expect(rowNames()).toEqual(['Clip 1'])
    expect(selRows()).toEqual([])
    expect(ctl().next).toBeNull()
  })
  it('Undo of a removal puts the row back and Next where it was', async () => {
    const { ctl } = await mountCtl()
    fireEvent.click(rows()[1]!) // Clip 2
    removeItem(1)
    expect(ctl().next).toBe(1) // Clip 3
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    expect(ctl().next).toBe(1) // Clip 2 again
    removeItem(0) // before Next
    expect(ctl().next).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    expect(ctl().next).toBe(1)
  })
  it('opening another playlist makes its first entry Next', async () => {
    const { ctl } = await mountCtl()
    fireEvent.click(rows()[2]!)
    expect(ctl().next).toBe(2)
    fireEvent.click(chip('Replays'))
    expect(ctl().open?.id).toBe('p2')
    expect(ctl().next).toBe(0)
    fireEvent.click(chip('Highlights'))
    expect(ctl().open?.id).toBe('p1')
    expect(ctl().next).toBe(0)
  })
  it('a clip taken out from the card or the + box (a change from outside) keeps Next on its entry', async () => {
    const { ctl } = await mountCtl()
    fireEvent.click(rows()[2]!) // Clip 3
    expect(ctl().next).toBe(2)
    await act(async () => {
      await actions.removeClipFromPlaylist('p1', 'clip:1')
    })
    expect(rowNames()).toEqual(['Clip 2', 'Clip 3'])
    expect(ctl().next).toBe(1) // still Clip 3
  })
  it('a clip taken out from outside, before the selected row: Next follows its entry, the highlight keeps its index', async () => {
    const { ctl } = await mountCtl()
    fireEvent.click(rows()[1]!) // Clip 2
    await act(async () => {
      await actions.removeClipFromPlaylist('p1', 'clip:1')
    })
    expect(rowNames()).toEqual(['Clip 2', 'Clip 3'])
    expect(ctl().next).toBe(0) // Next stays on Clip 2
    expect(selRows()).toEqual([1]) // the highlight is an index and is not reconciled: it now sits on Clip 3 (reported, app code unchanged)
  })
  it('+ Add another angle selects the new entry below its row, and Next goes with it (the selection is a click on that entry)', async () => {
    const { ctl } = await mountCtl()
    fireEvent.click(rows()[2]!) // Clip 3
    fireEvent.click(rows()[0]!.querySelector('.angbtn')!)
    fireEvent.click(screen.getAllByRole('menuitem').find((m) => m.textContent === '+ Add another angle')!)
    await vi.waitFor(() => expect(rows()).toHaveLength(4))
    expect(rowNames()[0]).toBe('Clip 1')
    expect(rowNames()[3]).toBe('Clip 3') // nothing else moved
    expect(selRows()).toEqual([1]) // the new entry
    expect(ctl().next).toBe(1)
  })
  it('the join hook gives an open playlist with no Next its first entry, and leaves a Next alone', async () => {
    await prepare()
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    const { result } = renderHook(() => usePlaylistCtl('g1'))
    await vi.waitFor(() => expect(result.current.open?.id).toBe('p1'))
    expect(result.current.next).toBe(0)
    act(() => result.current.setNext(2))
    act(() => result.current.hooks.onPlaylistJoin!(result.current.open!))
    expect(result.current.next).toBe(2)
    act(() => result.current.setNext(null))
    act(() => result.current.hooks.onPlaylistJoin!(result.current.open!))
    expect(result.current.next).toBe(0)
    act(() => result.current.hooks.onPlaylistJoin!(result.current.playlists[1]!)) // not the open one: nothing
    expect(result.current.next).toBe(0)
  })
})

describe('footer', () => {
  it('Clear: nothing with no entries; with entries it asks, Cancel keeps them, Clear empties', async () => {
    srv.playlists[0]!.items = []
    await setup()
    await loaded()
    fireEvent.click(screen.getByText('Clear'))
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()
    srv.playlists[0]!.items = [item(1), item(2)]
    await setup()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(screen.getByText('Clear'))
    const d = dialog()
    expect(within(d).getByText('Clear the playlist?')).toBeTruthy()
    expect(within(d).getByText('The clips stay under Clips.')).toBeTruthy()
    expect(within(d).getByText('Clear', { selector: 'button' }).className).toContain('danger')
    fireEvent.click(within(d).getByText('Cancel'))
    expect(rows()).toHaveLength(2)
    fireEvent.click(screen.getByText('Clear'))
    fireEvent.click(within(dialog()).getByText('Clear', { selector: 'button' }))
    expect(rows()).toHaveLength(0)
    expect(times()).toEqual(['00:00', '00:00', '00:00'])
    await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/playlists/p1', json: { items: [] } }]))
    expect(srv.clips).toHaveLength(3)
  })

  it('Save a copy (chip menu) asks with the exact texts and "<name> (copy)", copies on the server, opens the copy and toasts', async () => {
    srv.playlists[0]!.items = [item(1, { streamId: 'cam-2', audio: false }), item(2)]
    await setup()
    await loaded()
    fireEvent.contextMenu(chip('Highlights'))
    fireEvent.click(within(screen.getByRole('menu')).getByText('Save a copy…'))
    const d = dialog()
    expect(within(d).getByText('Save the playlist as')).toBeTruthy()
    expect(within(d).getByText('Saves a copy under a new name and opens it. The original stays in the folder.')).toBeTruthy()
    expect((within(d).getByRole('textbox') as HTMLInputElement).value).toBe('Highlights (copy)')
    fireEvent.change(within(d).getByRole('textbox'), { target: { value: 'Final cut' } })
    fireEvent.click(within(d).getByText('Save'))
    await vi.waitFor(() => expect(openChip()).toBe('Final cut'))
    expect(toastText()).toBe('Saved "Final cut"')
    expect(calls('POST')).toEqual([{ method: 'POST', path: '/playlists/p1/copy', json: { name: 'Final cut' } }])
    // the copy keeps each entry's camera and audio setting
    expect(chips()).toEqual(['Highlights 2', 'Replays 1', 'Final cut 2'])
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows()[0]!.querySelector('.c')!.textContent).toBe('Camera 2▾')
    expect((srv.playlists.at(-1)!.items as Item[])[0]).toMatchObject({ streamId: 'cam-2', audio: false })
    fireEvent.click(chip('Highlights')) // the original stays
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2'])
  })
  it('Save a copy sends earlier edits first, and says why when the server refuses', async () => {
    channelStreams()
    await setup()
    await loaded()
    await vi.waitFor(() => expect(cks(rows()[0]!)).toHaveLength(4))
    fireEvent.click(cks(rows()[0]!)[0]!) // an edit still on its way
    srv.fail = 'boom'
    fireEvent.contextMenu(chip('Highlights'))
    fireEvent.click(within(screen.getByRole('menu')).getByText('Save a copy…'))
    fireEvent.click(within(dialog()).getByText('Save'))
    await vi.waitFor(() => expect(toastText()).toBe('Could not save the playlist: boom'))
    expect(srv.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['PATCH /playlists/p1', 'POST /playlists/p1/copy'])
    expect(openChip()).toBe('Highlights')
  })

  it('the footer has Export where Save as… was', async () => {
    await setup()
    await loaded()
    expect(screen.queryByText('Save as…')).toBeNull()
    expect(screen.getByRole('button', { name: /Export/ }).hasAttribute('disabled')).toBe(false)
  })
  it('Export is never blocked by a running export: each press queues a job and nothing downloads by itself', async () => {
    exportPoll.ms = 20
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.href) })
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    const btn = () => document.querySelector<HTMLButtonElement>('#exportPl')!
    fireEvent.click(btn())
    await vi.waitFor(() => expect(srv.calls.filter((c) => c.path.endsWith('/export'))).toHaveLength(1))
    expect(btn().disabled).toBe(false)
    expect(btn().textContent).toMatch(/Export$/)
    fireEvent.click(btn())
    fireEvent.click(btn())
    await vi.waitFor(() => expect(srv.calls.filter((c) => c.path.endsWith('/export'))).toHaveLength(3))
    expect(srv.calls.filter((c) => c.path.endsWith('/export')).every((c) => c.path === '/playlists/p1/export')).toBe(true)
    expect(btn().disabled).toBe(false)
    expect(downloads).toEqual([])
    click.mockRestore()
  })
  it('Export goes to local disk with no body while there is no storage connection, and the destination choice is not shown (#232)', async () => {
    await setup()
    await loaded()
    expect(screen.queryByLabelText('Export destination')).toBeNull()
    fireEvent.click(screen.getByText('Export'))
    await vi.waitFor(() => expect(srv.calls.filter((c) => c.path.endsWith('/export'))).toHaveLength(1))
    expect(srv.calls.find((c) => c.path.endsWith('/export'))!.json).toBeUndefined()
  })
  it('Export sends the chosen storage connection as the destination (#232)', async () => {
    srv.buckets = [{ id: 'storageconn-1', name: 'Archive MinIO', bucket: 'replays', prefix: '' }]
    await setup()
    await loaded()
    const pick = await screen.findByLabelText('Export destination')
    expect((pick as HTMLSelectElement).value).toBe('local')
    fireEvent.change(pick, { target: { value: 'storageconn-1' } })
    fireEvent.click(screen.getByText('Export'))
    await vi.waitFor(() => expect(srv.calls.filter((c) => c.path.endsWith('/export'))).toHaveLength(1))
    expect(srv.calls.find((c) => c.path.endsWith('/export'))!.json).toEqual({ destination: 'storageconn-1' })
  })
  it('Export says why when the API refuses it', async () => {
    srv.exportRefuse = 'The playlist plays for 12 min 0 s, which is more than an export takes (10 min 0 s).'
    await setup()
    await loaded()
    fireEvent.click(screen.getByText('Export'))
    await vi.waitFor(() => expect(toastText()).toBe('Could not export the playlist: The playlist plays for 12 min 0 s, which is more than an export takes (10 min 0 s).'))
    expect(downloads).toEqual([])
    expect(document.querySelector<HTMLButtonElement>('#exportPl')!.disabled).toBe(false)
  })
  it('Cue with no entries toasts "The playlist is empty"', async () => {
    srv.playlists[0]!.items = []
    const { send } = await setup()
    await loaded()
    const cue = document.querySelector<HTMLElement>('#cuePl')!
    expect(cue.getAttribute('title')).toBe("Park the output on the Next clip's first frame, ready to roll")
    fireEvent.click(cue)
    expect(toastText()).toBe('The playlist is empty')
    expect(send).not.toHaveBeenCalled()
  })
  it('Cue parks on the selected entry (paused on In), on the entry\'s own camera, and toasts', async () => {
    srv.playlists[0]!.items = [item(1), item(2, { streamId: 'cam-2' })]
    const { send } = await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(rows()[1]!) // select Clip 2
    fireEvent.click(document.querySelector('#cuePl')!)
    await vi.waitFor(() => expect(toastText()).toBe('Cued Clip 2. Space rolls it.'))
    expect(cutToProgram).toHaveBeenCalledWith('g1', 1) // the entry's camera cam-2, not the clip's cam-1, cut straight to program
    const cmds = send.mock.calls.map((c) => c[0] as { cmd: string; in?: { t: string }; out?: { t: string }; to?: { t: string }; speed?: number })
    expect(cmds[0]).toMatchObject({ cmd: 'cue', in: { t: ns(200) } })
    expect(cmds[1]).toMatchObject({ cmd: 'seek', to: { t: ns(200) }, speed: 0 })
    expect(cmds.some((c) => c.cmd === 'play')).toBe(false)
  })
  it('an imported entry shows Imported instead of the angle menu, and a saved camera does not apply to it', async () => {
    srv.clips[1] = { ...clipDoc(2, 65, 'file-2'), imported: true }
    srv.playlists[0]!.items = [item(1), item(2, { streamId: 'cam-2' })]
    const { send } = await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows()[1]!.querySelector('.imptag')!.textContent).toBe('Imported')
    expect(rows()[1]!.querySelector('.cam')).toBeNull()
    expect(rows()[0]!.querySelector('.imptag')).toBeNull()
    expect(rows()[0]!.querySelector('.cam')).not.toBeNull()
    expect(rows()[1]!.querySelector('.thumb img')!.getAttribute('src')).toContain('streamId=file-2&')
    fireEvent.click(rows()[1]!)
    fireEvent.click(document.querySelector('#cuePl')!)
    await vi.waitFor(() => expect(toastText()).toBe('Cued Clip 2. Space rolls it.'))
    expect(cutToProgram).not.toHaveBeenCalled() // the saved camera is not cut to
    expect(send.mock.calls[0]![0]).toMatchObject({ cmd: 'cue', in: { t: ns(200) } })
  })
  it('Cue cues on PGM whichever screen is active: the Cue button is always PGM\'s (#42)', async () => {
    srv.playlists[0]!.items = [item(1)]
    const { send } = await setup(undefined, false, { screen: 'prv', inert: false })
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    fireEvent.click(document.querySelector('#cuePl')!)
    await vi.waitFor(() => expect(toastText()).toBe('Cued Clip 1. Space rolls it.'))
    expect(send.mock.calls.map((c) => (c[0] as { cmd: string }).cmd)).toEqual(['cue', 'seek'])
  })
  it('Cue with nothing selected uses the first entry; with the clip\'s own camera it does not switch', async () => {
    const { send } = await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(document.querySelector('#cuePl')!)
    await vi.waitFor(() => expect(toastText()).toBe('Cued Clip 1. Space rolls it.'))
    expect(send.mock.calls[0]![0]).toMatchObject({ cmd: 'cue', in: { t: ns(100) } })
  })
})

describe('a run that failed (#45)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }))
  afterEach(() => vi.useRealTimers())
  const WHY = 'Strom could not switch to the source of item 2 (Clip 2).'
  const fail = () => (srv.run = { running: false, state: 'failed', playlistId: 'p1', index: 1, total: 3, error: WHY })
  const tick = (ms = 1000) => act(async () => void vi.advanceTimersByTime(ms))
  const note = () => document.querySelector('.failnote')?.textContent ?? null
  /** A controller whose run was going, then failed on the next poll. */
  async function failedCtl() {
    run({ index: 1 })
    const { usePlaylistCtl } = await import('./usePlaylistCtl')
    await prepare()
    const hook = renderHook(() => usePlaylistCtl('g1'))
    await vi.waitFor(() => expect(hook.result.current.isPlaying(hook.result.current.open!)).toBe(true))
    fail()
    await tick()
    await vi.waitFor(() => expect(hook.result.current.failed).toBe(WHY))
    return hook
  }

  it('running then failed toasts the backend\'s error once, over later ticks, and shows it as a note', async () => {
    run({ index: 1 })
    await setup()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(note()).toBeNull()
    fail()
    await tick()
    await vi.waitFor(() => expect(toastText()).toBe(WHY))
    expect(note()).toBe(WHY)
    expect(playBtn().textContent).toContain('Play playlist')
    resetOverlays() // a second toast would show again
    const gets = srv.gets
    await tick(5000)
    expect(srv.gets).toBe(gets) // the poll that saw failed was the last one
    expect(toastText()).toBe('')
    expect(note()).toBe(WHY)
  })
  it('Play playlist and Stop take the note away; opening another playlist only hides it until the failed one is open again (#213)', async () => {
    const play = await failedCtl()
    play.unmount()
    for (const how of ['play', 'stop', 'switch'] as const) {
      const { result, unmount } = await failedCtl()
      if (how === 'play') {
        act(() => result.current.play())
        await vi.waitFor(() => expect(result.current.failed).toBeNull())
      } else if (how === 'stop') {
        await act(async () => result.current.stop())
        expect(result.current.failed).toBeNull()
      } else {
        // The note belongs to the playlist that failed: viewing another one hides it and does not dismiss it.
        act(() => void result.current.switchTo('p2'))
        expect(result.current.failed).toBeNull()
        act(() => void result.current.switchTo('p1'))
        expect(result.current.open?.id).toBe('p1')
        expect(result.current.failed).toBe(WHY)
      }
      unmount()
      cleanup()
    }
  })
  it('a failed run found on mount shows the note and does not toast', async () => {
    await prepare()
    fail()
    await setup(undefined, true)
    await vi.waitFor(() => expect(note()).toBe(WHY))
    expect(toastText()).toBe('')
    const gets = srv.gets
    await tick(5000)
    expect(srv.gets).toBe(gets)
    expect(toastText()).toBe('')
  })
  it('finished and stopped give neither a toast nor a note', async () => {
    for (const end of ['finished', 'stopped']) {
      run({ index: 1 })
      await setup()
      await vi.waitFor(() => expect(nowRows()).toEqual([1]))
      srv.run = { running: false, state: end, playlistId: 'p1', index: 2 }
      await tick()
      await vi.waitFor(() => expect(playBtn().textContent).toContain('Play playlist'))
      expect(toastText()).toBe('')
      expect(note()).toBeNull()
      cleanup()
    }
  })
})

describe('the angle menu on an entry (#57)', () => {
  const camBtn = (i: number) => rows()[i]!.querySelector<HTMLElement>('.angbtn')!
  const openMenu = (i: number) => fireEvent.click(camBtn(i))
  const menuItems = () => [...screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]')]
  const ready = async (n = 3) => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(n))
  }

  it('opens under the camera button with the cameras, the current one ticked, and + Add another angle', async () => {
    await ready()
    expect(camBtn(0).getAttribute('aria-haspopup')).toBe('menu')
    expect(camBtn(0).getAttribute('aria-expanded')).toBe('false')
    openMenu(0)
    expect(camBtn(0).getAttribute('aria-expanded')).toBe('true')
    expect(menuItems().map((m) => [m.getAttribute('role'), m.textContent, m.getAttribute('aria-checked')])).toEqual([
      ['menuitemradio', 'Camera 1'.padStart(9, '✓'), 'true'],
      ['menuitemradio', 'Camera 2', 'false'],
      ['menuitemradio', 'Camera 3', 'false'],
      ['menuitem', '+ Add another angle', null],
    ])
  })

  it('closes on Esc, and on a click outside', async () => {
    await ready()
    openMenu(0)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    openMenu(0)
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a click or double-click in the menu never selects, plays or renames the row', async () => {
    await ready()
    openMenu(1)
    expect(rows()[1]!.className).not.toContain('sel')
    fireEvent.doubleClick(screen.getByRole('menu'))
    fireEvent.doubleClick(camBtn(1))
    expect(calls('PUT')).toEqual([])
    fireEvent.click(menuItems()[1]!)
    expect(rows()[1]!.className).not.toContain('sel')
  })

  it('picking a camera changes that entry only: the playlist is patched, the clip is not', async () => {
    srv.playlists[0]!.items = [item(1), item(1), item(2)]
    await ready()
    openMenu(1)
    fireEvent.click(menuItems()[1]!)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    const [c] = calls('PATCH')
    expect(c!.path).toBe('/playlists/p1')
    expect((c!.json as { items: Item[] }).items.map((i) => i.streamId)).toEqual([undefined, 'cam-2', undefined])
    expect(rows()[1]!.querySelector('.nm')!.textContent).toBe('Camera 2')
    expect(rows()[0]!.querySelector('.nm')!.textContent).toBe('Camera 1')
    expect(calls('PATCH').some((x) => x.path.startsWith('/clips/'))).toBe(false)
  })

  it('picking the entry\'s camera again sends nothing', async () => {
    await ready()
    openMenu(0)
    fireEvent.click(menuItems()[0]!)
    expect(calls('PATCH')).toEqual([])
  })

  it('+ Add another angle makes a separate clip from the next camera and puts its entry right below, silent as the row is, and no speed of its own', async () => {
    srv.clips[0]!.tags = ['Goal']
    srv.playlists[0]!.items = [item(1, { speed: 0.5, audio: false }), item(2), item(3)]
    await ready()
    openMenu(0)
    fireEvent.click(menuItems()[3]!)
    await vi.waitFor(() => expect(rows()).toHaveLength(4))
    await vi.waitFor(() => expect(calls('POST').some((c) => c.path === '/clips')).toBe(true))
    const post = calls('POST').find((c) => c.path === '/clips')!.json as Record<string, unknown>
    expect(post).toMatchObject({ groupId: 'g1', streamId: 'cam-2', inT: ns(100), outT: ns(105), tags: ['Goal'] })
    expect(post.id).not.toBe('clip:1')
    expect(rowNames().slice(0, 2)).toEqual(['Clip 1', expect.stringMatching(/^Clip/)])
    expect(rows()[1]!.querySelector('.nm')!.textContent).toBe('Camera 2')
    expect(rows()[2]!.querySelector('.n')!.textContent).toBe('Clip 2') // nothing else moved
    await vi.waitFor(() => expect(calls('PATCH').filter((c) => c.path === '/playlists/p1').length).toBeGreaterThan(0))
    const items = (calls('PATCH').filter((c) => c.path === '/playlists/p1').at(-1)!.json as { items: Item[] }).items
    expect(items.map((i) => i.clipId)).toEqual(['clip:1', post.id, 'clip:2', 'clip:3'])
    expect(items[1]).toMatchObject({ audioChannels: [] })
    expect(items[1]).not.toHaveProperty('speed') // follows its clip (ADR-0015)
    expect(items[1]!.streamId).toBeUndefined() // the new clip's own camera
    // its own clip: the server's number gives it a name that is not the original's
    await vi.waitFor(() => expect(rows()[1]!.querySelector('.n')!.textContent).toMatch(/^Clip \d+$/))
    expect(rows()[1]!.querySelector('.n')!.textContent).not.toBe('Clip 1')
    // the new row is the selected one
    expect(rows()[1]!.className).toContain('sel')
    expect(rows()[0]!.className).not.toContain('sel')
  })

  it('+ Add another angle wraps round after the last camera', async () => {
    srv.playlists[0]!.items = [item(1, { streamId: 'cam-3' })]
    await ready(1)
    openMenu(0)
    fireEvent.click(menuItems()[3]!)
    await vi.waitFor(() => expect(calls('POST').some((c) => c.path === '/clips')).toBe(true))
    expect((calls('POST').find((c) => c.path === '/clips')!.json as { streamId: string }).streamId).toBe('cam-1')
  })
})

describe('Pause / Resume on the playing row (#154)', () => {
  const ready = async (over: Record<string, unknown> = {}) => {
    srv.playlists[0]!.items = [item(1), item(2), item(3)].map((it, i) => ({ entryId: `e${i + 1}`, enabled: true, ...it }))
    run({ entryId: 'e2', index: 1, ...over })
    await setup()
    await loaded()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
  }
  const btn = (i = 1) => rows()[i]!.querySelector<HTMLButtonElement>('.num .pp')
  it('shows a pause button while running, with its title, and no tag', async () => {
    await ready()
    expect(btn()!.title).toBe('Pause the playlist')
    expect(btn()!.querySelector('svg, .ic')).not.toBeNull()
    expect(rows()[1]!.querySelector('.tag.live')).toBeNull()
    expect(btn(0)).toBeNull() // other rows keep their number
    expect(rows()[0]!.querySelector('.num')!.textContent).toBe('1')
  })
  it('a click pauses on the backend, turns into a resume button, and does not select the row', async () => {
    await ready()
    fireEvent.click(btn()!)
    await vi.waitFor(() => expect(btn()!.title).toBe('Resume the playlist'))
    const c = calls('POST').find((x) => x.path.includes('/playlist/pause'))!
    expect(c.path).toBe('/groups/g1/playback/playlist/pause?player=a')
    expect(rows()[1]!.className).toContain('paused')
    expect(rows()[1]!.className).not.toContain('sel')
    fireEvent.click(btn()!)
    await vi.waitFor(() => expect(btn()!.title).toBe('Pause the playlist'))
    expect(calls('POST').some((x) => x.path === '/groups/g1/playback/playlist/resume?player=a')).toBe(true)
  })
  it('shows a resume button while paused', async () => {
    await ready({ state: 'paused' })
    expect(btn()!.title).toBe('Resume the playlist')
  })
  it('has no button while held', async () => {
    await ready({ state: 'held' })
    expect(btn()).toBeNull()
    expect(rows()[1]!.querySelector('.num svg, .num .ic')).not.toBeNull() // keeps its marker
  })
  it('a 409 re-reads the run and shows no toast', async () => {
    await ready()
    srv.transport409 = true
    fireEvent.click(btn()!)
    await vi.waitFor(() => expect(nowRows()).toEqual([]))
    expect(toastText()).toBe('')
  })
})

describe('editing a running playlist (#90, ADR-0016)', () => {
  const withIds = (items: Item[] = [item(1), item(2), item(3)]) => (srv.playlists[0]!.items = items.map((it, i) => ({ entryId: `e${i + 1}`, enabled: true, ...it })))
  const playing = (entryId: string, over: Record<string, unknown> = {}) => run({ entryId, index: 0, ...over })
  const pastRows = () => rows().flatMap((r, i) => (r.classList.contains('past') ? [i] : []))
  const dtx = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '' } })
  const dragOnto = (from: number, to: number) => {
    const t = dtx()
    fireEvent.dragStart(rows()[from]!, t)
    fireEvent.dragOver(rows()[to]!, t)
    return t
  }
  const ready90 = async () => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
  }

  it('finds the playing row by entryId (not by index), marks it with marks it, shows no drag handle and is not draggable', async () => {
    withIds()
    playing('e2', { index: 0 }) // the index is stale on purpose
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    const r = rows()[1]!
    expect(r.querySelector('.tag.live')).toBeNull() // no PLAYING tag (#154)
    expect((r.querySelector('.grip') as HTMLElement).style.visibility).toBe('hidden') // the space stays
    expect(r.getAttribute('draggable')).toBe('false')
    expect(rows()[0]!.getAttribute('draggable')).toBe('true')
    expect(rows()[0]!.querySelector('.tag.live')).toBeNull()
  })
  it('the progress bar follows the playhead and starts empty; paused keeps the row and the bar stays put', async () => {
    withIds()
    playing('e1', { playhead: { entryElapsedMs: 2500, entryRemainingMs: 2500, playlistRemainingMs: 80000 } }) // Clip 1 is 5 s
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    expect(rows()[0]!.querySelector<HTMLElement>('.prog')!.style.width).toBe('50%')
    expect(rows()[1]!.querySelector('.prog')).toBeNull()
    expect(rows()[0]!.className).not.toContain('paused')
    cleanup()
    withIds()
    playing('e1', { state: 'paused', playhead: { entryElapsedMs: 1000, entryRemainingMs: 4000, playlistRemainingMs: 80000 } })
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    expect(rows()[0]!.querySelector('.tag.live')).toBeNull()
    expect(rows()[0]!.className).toContain('paused')
    expect(rows()[0]!.querySelector<HTMLElement>('.prog')!.style.width).toBe('20%')
  })
  it('rows above the playing one are dimmed and say passed; one that played says played; Stop clears it', async () => {
    withIds()
    playing('e1')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    expect(pastRows()).toEqual([])
    playing('e3') // the run went to the last entry; e1 played, e2 was never played
    await vi.waitFor(() => expect(nowRows()).toEqual([2]), { timeout: 4000 })
    expect(pastRows()).toEqual([0, 1])
    expect(rows().map((r) => r.querySelector('.c .skipnote')?.textContent ?? '')).toEqual([' · played', ' · passed', ''])
  }, 15000)
  it('a row above the playing one that played says played', async () => {
    withIds()
    playing('e1')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    playing('e2')
    await vi.waitFor(() => expect(nowRows()).toEqual([1]), { timeout: 4000 })
    expect(rows()[0]!.className).toContain('past')
    expect(rows()[0]!.querySelector('.skipnote')!.textContent).toBe(' · played')
    // Stop: the marks go
    fireEvent.click(playBtn())
    await vi.waitFor(() => expect(playBtn().textContent).toContain('Play playlist'))
    expect(pastRows()).toEqual([])
    expect(document.querySelector('.skipnote')).toBeNull()
  }, 15000)
  it('a skipped row above the playing one says passed', async () => {
    withIds([item(1, { enabled: false }), item(2)])
    playing('e2')
    await ready90().catch(() => undefined)
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(rows()[0]!.querySelector('.skipnote')!.textContent).toBe(' · passed')
  })
  it('a row dragged from below the playing one to above it is passed; one dragged from above to below is no longer dimmed', async () => {
    withIds()
    playing('e2')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(pastRows()).toEqual([0])
    dragOnto(2, 0) // Clip 3 above the top row
    fireEvent.drop(rows()[0]!, dtx())
    await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 3', 'Clip 1', 'Clip 2']))
    expect(nowRows()).toEqual([2]) // still the same entry
    expect(pastRows()).toEqual([0, 1])
    // Clip 3 (row 0) back below the playing row: the bottom half of the last row
    const t = dtx()
    fireEvent.dragStart(rows()[0]!, t)
    const low = (type: 'dragOver' | 'drop') => {
      const ev = createEvent[type](rows()[2]!, t)
      Object.defineProperty(ev, 'clientY', { value: 1 }) // jsdom rows have no height: any y > 0 is the bottom half
      fireEvent(rows()[2]!, ev)
    }
    low('dragOver')
    expect(rows()[2]!.className).toContain('dropend')
    low('drop')
    await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3']))
    expect(nowRows()).toEqual([1])
    expect(pastRows()).toEqual([0])
  })
  it('a drop can land directly above or below the playing row, shown by the drop line, and the playing row cannot be dragged', async () => {
    withIds()
    playing('e2')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    dragOnto(2, 1) // top half of the playing row: above it
    expect(rows()[1]!.className).toContain('drop')
    fireEvent.drop(rows()[1]!, dtx())
    await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 1', 'Clip 3', 'Clip 2']))
    expect(nowRows()).toEqual([2])
    // the playing row's own dragStart is refused
    const t = dtx()
    const ev = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.assign(ev, t)
    rows()[2]!.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(document.querySelector('.prow.drop')).toBeNull()
  })
  it('the bin on the playing row is disabled with the hint "Playing now" and does nothing; other rows have a live bin', async () => {
    withIds()
    playing('e2')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    const bin = rows()[1]!.querySelector<HTMLButtonElement>('.bin')!
    expect(bin.disabled).toBe(true)
    expect(bin.title).toBe('Playing now')
    fireEvent.click(bin)
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    expect(screen.queryByText('Clip 2 removed')).toBeNull()
    expect(rows()[0]!.querySelector<HTMLButtonElement>('.bin')!.disabled).toBe(false)
  })
  it('removing another row does not stop the run; Undo puts it back in place with its entryId, speed and checkbox', async () => {
    withIds([item(1), item(2), item(3, { speed: 0.5, enabled: false })])
    playing('e1')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    removeItem(2)
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2'])
    expect(calls('DELETE')).toEqual([]) // the run goes on
    expect(playBtn().textContent).toContain('Stop')
    expect(screen.getByText('Clip 3 removed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    expect(screen.queryByText('Clip 3 removed')).toBeNull()
    expect(rows()[2]!.className).not.toContain('added') // an Undo is not an add
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
    const last = (calls('PATCH')[1]!.json as { items: (Item & { entryId: string })[] }).items
    expect(last.map((i) => i.entryId)).toEqual(['e1', 'e2', 'e3'])
    expect(last[2]).toMatchObject({ speed: 0.5, enabled: false })
    expect(rows()[2]!.querySelector('[role="checkbox"]')!.getAttribute('aria-checked')).toBe('false')
  })
  it('Undo of a row in the middle puts it back in the middle', async () => {
    withIds()
    playing('e1')
    await ready90()
    removeItem(1)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
  })
  it('the Undo bar goes after 5 seconds', async () => {
    withIds()
    playing('e1')
    await ready90()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      removeItem(2)
      expect(screen.getByText('Clip 3 removed')).toBeTruthy()
      await act(async () => void vi.advanceTimersByTime(4900))
      expect(screen.queryByText('Clip 3 removed')).not.toBeNull()
      await act(async () => void vi.advanceTimersByTime(200))
      expect(screen.queryByText('Clip 3 removed')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
  it('Total, Played and Left follow an edit made while the playlist plays', async () => {
    withIds()
    playing('e1', { playhead: { entryElapsedMs: 0, entryRemainingMs: 5000, playlistRemainingMs: 80000 } })
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    expect(times()).toEqual(['01:20', '00:00', '01:20'])
    removeItem(1)
    expect(times()).toEqual(['00:15', '00:00', '00:15'])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  })
  it('a clip added while the playlist plays goes at the end and shows ADDED for 3 seconds', async () => {
    withIds()
    playing('e1')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => void (await actions.addItem('p1', 'clip:2')))
      expect(rows()).toHaveLength(4)
      expect(rows()[3]!.querySelector('.tag.add')!.textContent).toBe('ADDED')
      expect(rows()[3]!.className).toContain('added')
      expect(rows()[0]!.querySelector('.tag.add')).toBeNull()
      await act(async () => void vi.advanceTimersByTime(2900))
      expect(document.querySelector('.tag.add')).not.toBeNull()
      await act(async () => void vi.advanceTimersByTime(3100))
      expect(document.querySelector('.tag.add')).toBeNull()
      expect(rows()[3]!.className).not.toContain('added')
    } finally {
      vi.useRealTimers()
    }
  })
  it('nothing is ADDED when the playlist is not playing', async () => {
    withIds()
    await ready90()
    await act(async () => void (await actions.addItem('p1', 'clip:2')))
    expect(rows()).toHaveLength(4)
    expect(document.querySelector('.tag.add')).toBeNull()
  })
  it('+ Add another angle while the playlist plays puts the new entry at the end', async () => {
    withIds()
    playing('e1')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    fireEvent.click(rows()[0]!.querySelector('.c .angbtn')!)
    fireEvent.click(screen.getAllByRole('menuitem').find((m) => m.textContent === '+ Add another angle')!)
    await vi.waitFor(() => expect(rows()).toHaveLength(4))
    expect(rowNames().slice(0, 3)).toEqual(['Clip 1', 'Clip 2', 'Clip 3'])
    expect(rows()[3]!.querySelector('.tag.add')).not.toBeNull()
  })
  it('the speed menu and the skip box still work on the playing row', async () => {
    withIds()
    playing('e1')
    await ready90()
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    fireEvent.click(rows()[0]!.querySelector('[role="checkbox"]')!)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect((calls('PATCH')[0]!.json as { items: Item[] }).items[0]).toMatchObject({ entryId: 'e1', enabled: false })
    fireEvent.click(screen.getByLabelText('Speed of Clip 1'))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /50%/ }))
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
    expect((calls('PATCH')[1]!.json as { items: Item[] }).items[0]).toMatchObject({ entryId: 'e1', speed: 0.5 })
  })
})

describe('the entry card (#211)', () => {
  const css = readFileSync(resolve(__dirname, 'playlistTab.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const shared = readFileSync(resolve(__dirname, 'clipsTab.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const ready = async (n = 3, entryScreen?: 'pgm' | 'prv', prv?: PrvLoad) => {
    await setup(undefined, false, undefined, prv, entryScreen)
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(n))
  }
  const framed = () => rows().map((r) => (r.classList.contains('on-pgm') ? 'pgm' : r.classList.contains('on-prv') ? 'prv' : '-'))

  it('is laid out as handle, picture with the number on it, then the title line, with the source and speed arrows and the bin at the far right', async () => {
    await ready()
    const r = rows()[0]!
    expect([...r.children].map((c) => c.className.split(' ')[0])).toEqual(['grip', 'tw', 'mid'])
    expect(r.querySelector('.tw > .thumb')).not.toBeNull()
    expect(r.querySelector('.tw > .num')!.textContent).toBe('1')
    const line = r.querySelector('.tline')!
    const kids = [...line.children].map((c) => (c.className.match(/\b(n|c|spm|sp|mono|skipbox|bin|more|rowmenu)\b/) ?? [''])[0])
    expect(kids.slice(0, 5)).toEqual(['n', 'c', 'spm', 'sp', 'mono'])
    expect(line.lastElementChild!.getAttribute('data-a')).toBe('del')
    expect(line.querySelector('.skipbox')).not.toBeNull()
    expect(r.querySelector('.angbtn .car')!.textContent).toBe('▾')
    expect(r.querySelector('.spmbtn')!.textContent).toMatch(/⌄$/)
  })
  it('has a Tracks line under the title line for a camera with channels, and none for a camera without', async () => {
    channelStreams()
    srv.playlists[0]!.items = [item(1), item(2, { streamId: 'cam-2' })]
    await ready(2)
    const tracks = (i: number) => rows()[i]!.querySelector('.pv[data-line="tracks"]')
    expect(tracks(0)!.querySelector('.pvl')!.textContent).toBe('Tracks')
    expect(cks(rows()[0]!)).toHaveLength(4)
    expect(tracks(1)).toBeNull()
  })
  it('the picture is the same 176 px, 16:9 card as a clip row, and the header keeps its own grid', () => {
    expect(shared).toMatch(/:is\(\.crow,\.prow\) \.thumb\{[^}]*width:176px[^}]*aspect-ratio:16\/9/)
    expect(css).toMatch(/\.thead\{display:grid[^}]*grid-template-columns:12px 20px 20px 72px/)
    expect(css).toMatch(/\.prow\{display:grid[^}]*grid-template-columns:16px 176px/)
    expect(css).not.toMatch(/\.prow\.now\{/)
    expect(css).toMatch(/\.prow \.grip\{align-self:center/)
  })
  it('the frame is the PGM class for the playing entry when its run is on air', async () => {
    run({ index: 1 })
    await ready(3, 'pgm')
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
    expect(framed()).toEqual(['-', 'pgm', '-'])
  })
  it('the frame is the PRV class for the playing entry when its run is not on air', async () => {
    run({ index: 2 })
    await ready(3, 'prv')
    await vi.waitFor(() => expect(nowRows()).toEqual([2]))
    expect(framed()).toEqual(['-', '-', 'prv'])
  })
  it('the entry edited on PRV has the PRV frame; the others have none', async () => {
    const holder: { open: PrvLoad['open'] } = { open: null }
    const prv = { load: vi.fn(() => Promise.resolve()), get open() { return holder.open }, leave: vi.fn() } as PrvLoad
    await ready(3, 'pgm', prv)
    expect(framed()).toEqual(['-', '-', '-'])
    fireEvent.doubleClick(rows()[1]!.querySelector('.thumb')!)
    holder.open = srv.clips[1] as never
    fireEvent.click(rows()[1]!)
    expect(framed()).toEqual(['-', 'prv', '-'])
  })
  it('the skip switch still toggles enabled, and Tracks still change the entry\'s channels', async () => {
    channelStreams()
    srv.playlists[0]!.items = [item(1, { audio: false }), item(2), item(3)]
    await ready()
    fireEvent.click(rows()[1]!.querySelector('.skipbox')!)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect((calls('PATCH')[0]!.json as { items: Item[] }).items[1]).toMatchObject({ enabled: false })
    fireEvent.click(cks(rows()[0]!)[0]!)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
    expect((calls('PATCH')[1]!.json as { items: Item[] }).items[0]).toMatchObject({ audioChannels: [0] })
  })
})

describe('duplicate a row (#300)', () => {
  const dupBtn = (i: number) => rows()[i]!.querySelector<HTMLButtonElement>('[data-a="dup"]')!
  const duplicate = (i: number) => fireEvent.click(dupBtn(i))
  const sent = () => (calls('PATCH').filter((c) => c.path === '/playlists/p1').at(-1)!.json as { items: (Item & { entryId?: string })[] }).items
  const ready = async (n: number) => {
    await setup()
    await loaded()
    await vi.waitFor(() => expect(rows()).toHaveLength(n))
  }
  const withIds = (items: Item[]) => (srv.playlists[0]!.items = items.map((it, i) => ({ entryId: `e${i + 1}`, enabled: true, ...it })))
  const selected = () => rows().flatMap((r, i) => (r.classList.contains('sel') ? [i] : []))

  it('copies clip, camera, speed, channels and on/off into a row right below, sent without an entryId', async () => {
    channelStreams()
    withIds([item(1, { streamId: 'cam-1', speed: 0.5, audio: undefined, audioChannels: [1, 3], enabled: false }), item(2)])
    await ready(2)
    duplicate(0)
    expect(rowNames()).toEqual(['Clip 1', 'Clip 1', 'Clip 2'])
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(sent()[1]).toStrictEqual({ clipId: 'clip:1', streamId: 'cam-1', speed: 0.5, audioChannels: [1, 3], enabled: false })
    expect(sent()[0]).toMatchObject({ entryId: 'e1' })
    expect(sent()[2]).toMatchObject({ entryId: 'e2' })
    expect(selected()).toEqual([1])
    expect(calls('POST').filter((c) => c.path === '/clips')).toEqual([]) // no copy of the clip
  })
  it('keeps the entry\'s audio transition overrides, on the copy and on the rows that are saved back (#308)', async () => {
    withIds([item(1, { audioTransition: { type: 'vFade', durationMs: 500 } }), item(2)])
    await ready(2)
    duplicate(0)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(sent().map((i) => i.audioTransition)).toEqual([{ type: 'vFade', durationMs: 500 }, { type: 'vFade', durationMs: 500 }, undefined])
  })
  it('a row without a speed or camera of its own still follows its clip', async () => {
    withIds([{ clipId: 'clip:1', audioChannels: [] }])
    await ready(1)
    duplicate(0)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(sent()[1]).toStrictEqual({ clipId: 'clip:1', enabled: true, audioChannels: [] })
    await act(async () => void (await actions.setClipSpeed('clip:1', 0.25)))
    expect([0, 1].map((i) => rows()[i]!.querySelector('.mono')!.textContent)).toEqual(['00:20', '00:20'])
  })
  it('an old row with audio off gives a silent copy', async () => {
    withIds([item(1, { audio: false })])
    await ready(1)
    duplicate(0)
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(sent()[1]).toMatchObject({ audioChannels: [] })
  })
  it('the last row can be duplicated, and Total counts every row that is on', async () => {
    withIds([item(1), item(2)])
    await ready(2)
    expect(times()[0]).toBe('01:10')
    duplicate(1)
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 2'])
    expect(times()[0]).toBe('02:15')
    expect(chips()[0]).toBe('Highlights 3')
  })
  it('each copy is moved, switched off, given its own camera, speed and sound, and removed on its own', async () => {
    channelStreams()
    withIds([item(1, { audio: undefined, audioChannels: [0] }), item(2)])
    await ready(2)
    await vi.waitFor(() => expect(cks(rows()[0]!)).toHaveLength(4))
    duplicate(0)
    const original = { entryId: 'e1', clipId: 'clip:1', speed: 1, audioChannels: [0], enabled: true }
    const last = async (n: number) => {
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(n))
      return sent()
    }
    await last(1)
    fireEvent.click(rows()[1]!.querySelector('[role="checkbox"]')!)
    let items = await last(2)
    expect(items[0]).toMatchObject(original)
    expect(items[1]).toMatchObject({ enabled: false })
    fireEvent.click(rows()[1]!.querySelector('.angbtn')!)
    fireEvent.click(screen.getAllByRole('menuitemradio')[1]!) // Camera 2
    items = await last(3)
    expect(items[0]).not.toHaveProperty('streamId')
    expect(items[1]).toMatchObject({ streamId: 'cam-2' })
    fireEvent.click(rows()[1]!.querySelector<HTMLElement>('[aria-label="Speed of Clip 1"]')!)
    fireEvent.click(screen.getByRole('menuitemradio', { name: /50%/ }))
    items = await last(4)
    expect(items[0]).toMatchObject(original)
    expect(items[1]).toMatchObject({ speed: 0.5 })
    // Back to a camera with four channels, so the copy's sound can be changed.
    fireEvent.click(rows()[1]!.querySelector('.angbtn')!)
    fireEvent.click(screen.getAllByRole('menuitemradio')[0]!)
    await last(5)
    fireEvent.click(cks(rows()[1]!)[2]!)
    items = await last(6)
    expect(items[0]).toMatchObject(original)
    expect(items[1]).toMatchObject({ audioChannels: [0, 2] })
    // Move the copy to the end, then remove it: the original is as it was.
    act(() => actions.moveItemAbove('p1', 1, 3))
    items = await last(7)
    expect(items.map((i) => i.clipId)).toEqual(['clip:1', 'clip:2', 'clip:1'])
    expect(items[2]).toMatchObject({ speed: 0.5, enabled: false })
    removeItem(2)
    items = await last(8)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject(original)
  })
  it('while the playlist plays the copy goes at the end and shows ADDED; the playing row stays marked', async () => {
    withIds([item(1), item(2), item(3)])
    run({ entryId: 'e1', index: 0 })
    await ready(3)
    await vi.waitFor(() => expect(nowRows()).toEqual([0]))
    duplicate(0)
    expect(rowNames()).toEqual(['Clip 1', 'Clip 2', 'Clip 3', 'Clip 1'])
    expect(nowRows()).toEqual([0])
    expect(rows()[3]!.querySelector('.tag.add')).not.toBeNull()
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
    expect(sent()[3]).not.toHaveProperty('entryId')
  })
  it('the same clip on two rows in a row: the row with the run\'s entryId is the one marked', async () => {
    withIds([item(1), item(1), item(2)])
    run({ entryId: 'e2', index: 0 })
    await ready(3)
    await vi.waitFor(() => expect(nowRows()).toEqual([1]))
  })
  it('the clip\'s playlist button turned off takes out every row of the clip', async () => {
    withIds([item(1), item(2)])
    await ready(2)
    duplicate(0)
    await act(async () => void (await actions.removeClipFromPlaylist('p1', 'clip:1')))
    expect(rowNames()).toEqual(['Clip 2'])
  })
})

describe('audio transitions (#309)', () => {
  const NOTE = 'Note: the sound plays without these transitions for now.'
  const doc = () => srv.playlists.find((p) => p.id === 'p1')! as Doc & { items: Item[] }
  const rowEls = () => [...document.querySelectorAll<HTMLElement>('.prow')]
  const panel = () => screen.getByRole('group', { name: 'Audio transitions' })
  const trn = (n: number) => screen.getByRole('button', { name: new RegExp(`^Transition into entry ${n},`) })
  /** The fields under the playlist heading (0) or the entries heading (1). */
  const fields = (n: 0 | 1) => within(panel().querySelectorAll<HTMLElement>('.tfields')[n]!)
  const field = (n: 0 | 1, label: string) => fields(n).getByLabelText(label) as HTMLInputElement
  const type = (el: HTMLInputElement, value: string) => {
    fireEvent.change(el, { target: { value } })
    fireEvent.keyDown(el, { key: 'Enter' })
  }
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  const patches = () => srv.calls.filter((c) => c.method === 'PATCH').map((c) => c.json as { items?: Item[]; audioTransition?: unknown })

  async function open(items: Item[] = [item(1), item(2), item(3)], transition: object = { type: 'mix', durationMs: 200 }) {
    srv.clips = [clipDoc(1, 4), clipDoc(2, 4), clipDoc(3, 4)]
    srv.playlists = [{ ...plDoc('p1', 'Highlights', items), audioTransition: transition }]
    await setup(undefined, true)
    await act(async () => { await loadLibrary() })
    fireEvent.click(screen.getByRole('button', { name: 'Transitions' }))
    fireEvent.click(within(document.querySelector<HTMLElement>('.tpanel')!).getByRole('button', { name: 'Audio transitions' }))
    srv.calls.length = 0
  }
  beforeEach(async () => {
    await prepare()
    srv.defaults = null
    srv.transitions = false
  })

  it('does not show the note when Strom has transitions', async () => {
    srv.transitions = true
    await open()
    await flush()
    expect(within(panel()).queryByText(NOTE)).toBeNull()
  })

  it('shows the note, and the playlist fades can be set on the playlist', async () => {
    await open()
    await flush()
    expect(within(panel()).getByText(NOTE)).toBeTruthy()
    type(field(0, 'Playlist fade-in (ms)'), '500')
    type(field(0, 'Playlist fade-out (ms)'), '700')
    await flush()
    expect(patches().map((p) => p.audioTransition)).toEqual([{ fadeInMs: 500 }, { fadeOutMs: 700 }])
  })

  it('changing the playlist duration changes it for every entry without its own, and for no other', async () => {
    await open([item(1), item(2, { audioTransition: { durationMs: 900 } }), item(3)])
    type(field(0, 'Duration (ms)'), '600')
    await flush()
    expect(patches()).toEqual([{ audioTransition: { durationMs: 600 } }])
    const shown = [1, 2, 3].map((n) => {
      fireEvent.click(rowEls()[n - 1]!)
      return field(1, 'Duration (ms)').value
    })
    expect(shown).toEqual(['600', '900', '600'])
  })

  it('on an entry, Duration cannot be edited for Cut and Curve only for Mix; on the playlist both always can', async () => {
    await open([item(1, { audioTransition: { type: 'cut' } }), item(2), item(3, { audioTransition: { type: 'vFade' } })], { type: 'cut' })
    fireEvent.click(fields(0).getByRole('button', { name: 'More' }))
    expect(field(0, 'Duration (ms)').disabled).toBe(false)
    expect(field(0, 'Crossfade curve').disabled).toBe(false)
    fireEvent.click(rowEls()[0]!)
    fireEvent.click(fields(1).getByRole('button', { name: 'More' }))
    expect(field(1, 'Duration (ms)').disabled).toBe(true)
    expect(field(1, 'Crossfade curve').disabled).toBe(true)
    fireEvent.change(field(1, 'Transition type'), { target: { value: 'mix' } })
    expect(field(1, 'Duration (ms)').disabled).toBe(false)
    expect(field(1, 'Crossfade curve').disabled).toBe(false)
    fireEvent.change(field(1, 'Transition type'), { target: { value: 'fadeIn' } })
    expect(field(1, 'Duration (ms)').disabled).toBe(false)
    expect(field(1, 'Crossfade curve').disabled).toBe(true)
  })

  it('marks an entry with an override, says which values are its own, and loses the mark when all are reset', async () => {
    await open()
    fireEvent.click(rowEls()[1]!)
    expect(panel().textContent).toContain('Into entry 2, from the entry before it')
    fireEvent.change(field(1, 'Transition type'), { target: { value: 'vFade' } })
    type(field(1, 'Duration (ms)'), '800')
    await flush()
    expect(trn(2).className).toContain('own')
    expect(trn(2).getAttribute('aria-label')).toContain('has its own audio settings')
    expect(trn(1).className).not.toContain('own')
    expect(fields(1).getAllByText('Own')).toHaveLength(2)
    fireEvent.click(fields(1).getByRole('button', { name: "Reset Transition type to the playlist's" }))
    await flush()
    expect(doc().items[1]!.audioTransition).toEqual({ durationMs: 800 })
    expect(field(1, 'Transition type').value).toBe('mix')
    expect(trn(2).className).toContain('own')
    fireEvent.click(fields(1).getByRole('button', { name: "Reset Duration to the playlist's" }))
    await flush()
    expect(doc().items[1]).not.toHaveProperty('audioTransition')
    expect(trn(2).className).not.toContain('own')
  })

  it('sets V fade on three selected entries in one save, leaves their other settings, and resets all three in one', async () => {
    await open([item(1, { audioTransition: { durationMs: 100 } }), item(2, { audioTransition: { type: 'cut', offsetMs: -50 } }), item(3)])
    fireEvent.click(rowEls()[0]!)
    fireEvent.click(rowEls()[1]!, { ctrlKey: true })
    fireEvent.click(rowEls()[2]!, { metaKey: true })
    expect(panel().textContent).toContain('Into each of 3 selected entries')
    expect(field(1, 'Duration (ms)').value).toBe('')
    expect(field(1, 'Duration (ms)').placeholder).toBe('Mixed')
    fireEvent.change(field(1, 'Transition type'), { target: { value: 'vFade' } })
    await flush()
    expect(patches()).toHaveLength(1)
    expect(doc().items.map((i) => i.audioTransition)).toEqual([{ type: 'vFade', durationMs: 100 }, { type: 'vFade', offsetMs: -50 }, { type: 'vFade' }])
    fireEvent.click(within(panel()).getByRole('button', { name: "Use the playlist's audio settings" }))
    await flush()
    expect(patches()).toHaveLength(2)
    expect(doc().items.filter((i) => 'audioTransition' in i)).toEqual([])
    expect(document.querySelector('.trn.own')).toBeNull()
  })

  it('selecting several entries (buttons, Shift) starts and cues nothing and leaves Next; a plain click selects one as before', async () => {
    await open()
    fireEvent.click(rowEls()[0]!)
    fireEvent.click(trn(2))
    fireEvent.click(trn(3))
    expect([1, 2, 3].map((n) => trn(n).getAttribute('aria-pressed'))).toEqual(['true', 'true', 'true'])
    fireEvent.click(trn(2))
    expect(panel().textContent).toContain('Into each of 2 selected entries')
    fireEvent.click(rowEls()[2]!, { shiftKey: true })
    expect(panel().textContent).toContain('Into each of 3 selected entries')
    expect(rowEls()[0]!.className).toContain(' sel')
    expect(srv.calls).toEqual([])
    fireEvent.click(rowEls()[1]!)
    expect(rowEls()[1]!.className).toContain(' sel')
    expect(panel().textContent).toContain('Into entry 2,')
    expect(document.querySelector('.prow.multi')).toBeNull()
  })

  const closed = () => screen.queryByRole('group', { name: 'Audio transitions' }) === null
  const toggle = () => screen.getByRole('button', { name: 'Transitions' })
  const nextRows = () => rowEls().map((r) => r.className.includes(' sel'))

  it('Fade again on the only selected entry closes the panel, when Fade opened it', async () => {
    await open()
    fireEvent.click(toggle()) // closed again: the panel is opened by Fade below
    fireEvent.click(trn(2))
    expect(panel().textContent).toContain('Into entry 2,')
    fireEvent.click(trn(2))
    expect(closed()).toBe(true)
    expect(trn(2).getAttribute('aria-pressed')).toBe('false')
    expect(srv.calls).toEqual([])
  })

  it('Fade on the only selected entry closes a panel opened with Transitions, picked by Fade or by its row', async () => {
    await open()
    fireEvent.click(trn(2))
    expect(panel().textContent).toContain('Into entry 2,')
    fireEvent.click(trn(2))
    expect(closed()).toBe(true)
    fireEvent.click(toggle())
    fireEvent.click(rowEls()[2]!)
    const before = nextRows()
    srv.calls.length = 0
    fireEvent.click(trn(3))
    expect(closed()).toBe(true)
    expect(nextRows()).toEqual(before)
    expect(srv.calls).toEqual([])
  })

  it('with several entries selected, Fade only removes that one; on an entry not selected, it adds it', async () => {
    await open()
    fireEvent.click(rowEls()[0]!)
    fireEvent.click(trn(2))
    expect(panel().textContent).toContain('Into each of 2 selected entries')
    fireEvent.click(trn(1))
    expect(panel().textContent).toContain('Into entry 2,')
    expect(trn(1).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(trn(2))
    expect(closed()).toBe(true)
  })

  it('has a close button that closes the panel and changes no setting; Transitions still opens and closes it', async () => {
    await open()
    fireEvent.click(rowEls()[1]!)
    const before = nextRows()
    srv.calls.length = 0
    fireEvent.click(within(panel()).getByRole('button', { name: 'Close the transitions' }))
    expect(closed()).toBe(true)
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(nextRows()).toEqual(before)
    await flush()
    expect(srv.calls).toEqual([])
    fireEvent.click(toggle())
    expect(panel().textContent).toContain('Into entry 2,')
    fireEvent.click(toggle())
    expect(closed()).toBe(true)
  })

  it('a value typed in a field is saved when the field is left for the close button', async () => {
    await open()
    const input = field(0, 'Duration (ms)')
    fireEvent.change(input, { target: { value: '600' } })
    fireEvent.blur(input)
    fireEvent.click(within(panel()).getByRole('button', { name: 'Close the transitions' }))
    await flush()
    expect(patches()).toEqual([{ audioTransition: { durationMs: 600 } }])
  })

  it('takes a negative offset, and shows a readable error for a value outside the limits without saving it', async () => {
    await open()
    fireEvent.click(fields(0).getByRole('button', { name: 'More' }))
    type(field(0, 'Offset (ms)'), '-300')
    type(field(0, 'Duration (ms)'), '2001')
    await flush()
    expect(patches()).toEqual([{ audioTransition: { offsetMs: -300 } }])
    expect(within(panel()).getByRole('alert').textContent).toBe('Duration: type whole milliseconds, 0 to 2000.')
    expect(field(0, 'Duration (ms)').getAttribute('aria-invalid')).toBe('true')
  })

  it('shows what another page changed when the library is read again', async () => {
    await open()
    fireEvent.click(rowEls()[0]!)
    doc().audioTransition = { type: 'fadeOut', durationMs: 1200 }
    doc().items = [item(1, { audioTransition: { durationMs: 40 } }), item(2), item(3)]
    await act(async () => { await loadLibrary() })
    expect(field(0, 'Duration (ms)').value).toBe('1200')
    expect(field(1, 'Duration (ms)').value).toBe('40')
    expect(trn(1).className).toContain('own')
  })

  it('a playlist made after the defaults changed has the new values', async () => {
    await open()
    srv.defaults = { type: 'fadeIn', durationMs: 750, alignment: 'end', offsetMs: 0, curve: 'linear', fadeInMs: 90, fadeOutMs: 0 }
    await act(async () => {
      actions.createPlaylist('New one', 'g1')
      await new Promise((r) => setTimeout(r, 20))
    })
    fireEvent.click(chip('New one'))
    expect(field(0, 'Transition type').value).toBe('fadeIn')
    expect(field(0, 'Duration (ms)').value).toBe('750')
    expect(field(0, 'Playlist fade-in (ms)').value).toBe('90')
  })
})

describe('video transitions (#331)', () => {
  const NOTE = 'Note: the picture cuts between the clips for now.'
  const doc = () => srv.playlists.find((p) => p.id === 'p1')! as Doc & { items: Item[] }
  const rowEls = () => [...document.querySelectorAll<HTMLElement>('.prow')]
  const panel = () => screen.getByRole('group', { name: 'Video transitions' })
  const trn = (n: number) => screen.getByRole('button', { name: new RegExp(`^Transition into entry ${n},`) })
  /** The fields under the playlist heading (0) or the entries heading (1). */
  const fields = (n: 0 | 1) => within(panel().querySelectorAll<HTMLElement>('.tfields')[n]!)
  const field = (n: 0 | 1, label: string) => fields(n).getByLabelText(label) as HTMLInputElement
  const more = (n: 0 | 1) => fireEvent.click(fields(n).getByRole('button', { name: 'More' }))
  const type = (el: HTMLInputElement, value: string) => {
    fireEvent.change(el, { target: { value } })
    fireEvent.keyDown(el, { key: 'Enter' })
  }
  const pick = (n: 0 | 1, value: string) => fireEvent.change(field(n, 'Transition type'), { target: { value } })
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  const patches = () => srv.calls.filter((c) => c.method === 'PATCH').map((c) => c.json as { items?: Item[]; videoTransition?: unknown; audioTransition?: unknown })
  const selectAll = () => {
    fireEvent.click(rowEls()[0]!)
    fireEvent.click(rowEls()[2]!, { shiftKey: true })
  }

  async function open(items: Item[] = [item(1), item(2), item(3)], video: object | undefined = undefined) {
    srv.clips = [clipDoc(1, 4), clipDoc(2, 4), clipDoc(3, 4)]
    srv.playlists = [{ ...plDoc('p1', 'Highlights', items), ...(video ? { videoTransition: video } : {}) }]
    await setup(undefined, true)
    await act(async () => { await loadLibrary() })
    fireEvent.click(screen.getByRole('button', { name: 'Transitions' }))
    srv.calls.length = 0
  }
  beforeEach(async () => {
    await prepare()
    srv.defaults = null
    srv.videoDefaults = null
    srv.videoSupport = false
  })

  it('does not show the note when Strom has video transitions (#332)', async () => {
    srv.videoSupport = true
    await open()
    await flush()
    expect(within(panel()).queryByText(NOTE)).toBeNull()
  })

  it('opens on the video settings, apart from the audio ones, and shows the note when Strom has audio transitions but no video ones', async () => {
    srv.transitions = true
    await open()
    await flush()
    expect(within(panel()).getByText(NOTE)).toBeTruthy()
    fireEvent.click(within(panel()).getByRole('button', { name: 'Audio transitions' }))
    expect(screen.queryByRole('group', { name: 'Video transitions' })).toBeNull()
    expect(screen.queryByText(NOTE)).toBeNull()
    expect(screen.getByRole('group', { name: 'Audio transitions' })).toBeTruthy()
  })

  it('choosing Mix on a playlist with the built-in defaults gives 400 ms and writes only the type', async () => {
    await open()
    expect(field(0, 'Transition type').value).toBe('cut')
    pick(0, 'mix')
    await flush()
    expect(field(0, 'Duration (ms)').value).toBe('400')
    expect(patches()).toEqual([{ videoTransition: { type: 'mix' } }])
  })

  it('changing the playlist duration changes it for every entry without its own, and for no other', async () => {
    await open([item(1), item(2, { videoTransition: { durationMs: 900 } }), item(3)], { type: 'mix' })
    type(field(0, 'Duration (ms)'), '600')
    await flush()
    expect(patches()).toEqual([{ videoTransition: { durationMs: 600 } }])
    const shown = [1, 2, 3].map((n) => {
      fireEvent.click(rowEls()[n - 1]!)
      return field(1, 'Duration (ms)').value
    })
    expect(shown).toEqual(['600', '900', '600'])
  })

  it('sets the fades, the fade colour and the wipe direction on the playlist, all editable for Cut', async () => {
    await open()
    more(0)
    for (const label of ['Duration (ms)', 'Alignment', 'Curve', 'Fade colour', 'Wipe direction', 'Playlist fade-in (ms)', 'Playlist fade-out (ms)'])
      expect(field(0, label).disabled).toBe(false)
    type(field(0, 'Playlist fade-in (ms)'), '500')
    type(field(0, 'Playlist fade-out (ms)'), '700')
    fireEvent.change(field(0, 'Fade colour'), { target: { value: '#ff8800' } })
    await flush()
    expect(patches()).toEqual([{ videoTransition: { fadeInMs: 500 } }, { videoTransition: { fadeOutMs: 700 } }, { videoTransition: { fadeColour: '#ff8800' } }])
    expect(field(0, 'Fade colour').value).toBe('#ff8800')
  })

  it('on an entry, each setting can be edited only for the types that use it', async () => {
    await open()
    fireEvent.click(rowEls()[0]!)
    more(1)
    const editable = () => ['Duration (ms)', 'Alignment', 'Curve', 'Fade colour', 'Wipe direction'].filter((l) => !field(1, l).disabled)
    const timing = ['Duration (ms)', 'Alignment', 'Curve']
    const expected = { cut: [], mix: timing, wipe: [...timing, 'Wipe direction'], fadeIn: [...timing, 'Fade colour'], fadeOut: [...timing, 'Fade colour'], vFade: [...timing, 'Fade colour'] }
    for (const [t, labels] of Object.entries(expected)) {
      pick(1, t)
      expect([t, editable()]).toEqual([t, labels])
    }
    expect(fields(1).queryByLabelText('Playlist fade-in (ms)')).toBeNull()
  })

  it('a setting not used by every selected entry cannot be edited for them', async () => {
    await open([item(1, { videoTransition: { type: 'wipe' } }), item(2, { videoTransition: { type: 'mix' } }), item(3)])
    fireEvent.click(rowEls()[0]!)
    fireEvent.click(rowEls()[1]!, { ctrlKey: true })
    more(1)
    expect(field(1, 'Transition type').value).toBe('')
    expect(field(1, 'Duration (ms)').disabled).toBe(false)
    expect(field(1, 'Wipe direction').disabled).toBe(true)
  })

  it('marks an entry with a video override apart from an audio one, says which values are its own, and loses the mark when all are reset', async () => {
    await open([item(1, { audioTransition: { durationMs: 100 } }), item(2), item(3)])
    const marks = (n: number) => [...trn(n).querySelectorAll('b')].map((b) => b.className)
    expect(marks(1)).toEqual(['amark'])
    fireEvent.click(rowEls()[1]!)
    pick(1, 'mix')
    type(field(1, 'Duration (ms)'), '800')
    await flush()
    expect(marks(2)).toEqual(['vmark'])
    expect(trn(2).getAttribute('aria-label')).toContain('has its own video settings')
    expect(trn(1).getAttribute('aria-label')).toContain('has its own audio settings')
    expect(fields(1).getAllByText('Own')).toHaveLength(2)
    fireEvent.click(fields(1).getByRole('button', { name: "Reset Transition type to the playlist's" }))
    await flush()
    expect(doc().items[1]!.videoTransition).toEqual({ durationMs: 800 })
    expect(marks(2)).toEqual(['vmark'])
    fireEvent.click(fields(1).getByRole('button', { name: "Reset Duration to the playlist's" }))
    await flush()
    expect(doc().items[1]).not.toHaveProperty('videoTransition')
    expect(marks(2)).toEqual([])
    expect(trn(2).className).not.toContain('own')
  })

  it('sets Mix on three selected entries in one save and changes nothing else', async () => {
    await open([item(1, { videoTransition: { durationMs: 100 }, audioTransition: { type: 'vFade' } }), item(2, { videoTransition: { type: 'wipe', wipeDirection: 'rightToLeft' } }), item(3, { speed: 0.5 })])
    selectAll()
    const before = structuredClone(doc().items)
    pick(1, 'mix')
    await flush()
    expect(patches()).toHaveLength(1)
    expect(Object.keys(patches()[0]!)).toEqual(['items'])
    expect(doc().items).toEqual(before.map((i) => ({ ...i, videoTransition: { ...i.videoTransition, type: 'mix' } })))
  })

  it('resets the video settings of three selected entries in one save and leaves their audio settings', async () => {
    const audio = { durationMs: 100 }
    await open([1, 2, 3].map((n) => item(n, { videoTransition: { type: 'mix' }, audioTransition: audio })))
    selectAll()
    fireEvent.click(within(panel()).getByRole('button', { name: "Use the playlist's video settings" }))
    await flush()
    expect(patches()).toHaveLength(1)
    expect(doc().items.map((i) => [i.videoTransition, i.audioTransition])).toEqual([[undefined, audio], [undefined, audio], [undefined, audio]])
    expect(document.querySelector('.vmark')).toBeNull()
    expect(document.querySelectorAll('.amark')).toHaveLength(3)
  })

  it('resetting audio leaves the video settings', async () => {
    await open([item(1, { videoTransition: { type: 'mix' }, audioTransition: { durationMs: 100 } }), item(2), item(3)])
    fireEvent.click(rowEls()[0]!)
    fireEvent.click(within(panel()).getByRole('button', { name: 'Audio transitions' }))
    fireEvent.click(screen.getByRole('button', { name: "Use the playlist's audio settings" }))
    await flush()
    expect(doc().items[0]!.videoTransition).toEqual({ type: 'mix' })
    expect(doc().items[0]).not.toHaveProperty('audioTransition')
  })

  it('selecting several entries starts, stops and cues nothing', async () => {
    await open()
    selectAll()
    fireEvent.click(trn(2))
    fireEvent.click(rowEls()[1]!, { ctrlKey: true })
    expect(srv.calls).toEqual([])
    expect(cutToProgram).not.toHaveBeenCalled()
  })

  it('saves a change while the playlist plays', async () => {
    srv.run = { running: true, state: 'running', playlistId: 'p1', index: 0, total: 3, queued: 1, round: 0 }
    await open()
    fireEvent.click(rowEls()[1]!)
    srv.calls.length = 0
    pick(0, 'wipe')
    pick(1, 'mix')
    await flush()
    expect(patches()).toHaveLength(2)
    expect(srv.calls.every((c) => c.method === 'PATCH')).toBe(true)
  })

  it('shows a readable error for a value outside the limits and does not save it', async () => {
    await open()
    type(field(0, 'Duration (ms)'), '2001')
    await flush()
    expect(patches()).toEqual([])
    expect(within(panel()).getByRole('alert').textContent).toBe('Duration: type whole milliseconds, 0 to 2000.')
  })

  it('shows what another page changed when the library is read again', async () => {
    await open()
    fireEvent.click(rowEls()[0]!)
    doc().videoTransition = { type: 'fadeOut', durationMs: 1200 }
    doc().items = [item(1, { videoTransition: { durationMs: 40 } }), item(2), item(3)]
    await act(async () => { await loadLibrary() })
    expect(field(0, 'Duration (ms)').value).toBe('1200')
    expect(field(1, 'Duration (ms)').value).toBe('40')
    expect(trn(1).querySelector('.vmark')).toBeTruthy()
  })

  it('a playlist made after the defaults changed has the new values', async () => {
    await open()
    srv.videoDefaults = { type: 'wipe', durationMs: 750, alignment: 'end', curve: 'linear', fadeColour: '#112233', wipeDirection: 'rightToLeft', fadeInMs: 90, fadeOutMs: 0 }
    await act(async () => {
      actions.createPlaylist('New one', 'g1')
      await new Promise((r) => setTimeout(r, 20))
    })
    fireEvent.click(chip('New one'))
    more(0)
    expect(field(0, 'Transition type').value).toBe('wipe')
    expect(field(0, 'Duration (ms)').value).toBe('750')
    expect(field(0, 'Fade colour').value).toBe('#112233')
    expect(field(0, 'Playlist fade-in (ms)').value).toBe('90')
  })

  it('keeps the rows compact while the panel is open, and as they were when it closes', async () => {
    await open()
    expect(rowEls().every((r) => r.className.includes(' compact'))).toBe(true)
    expect(document.querySelector('.list')!.className).toContain('withpanel')
    expect((document.getElementById('compactPlaylist') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(panel()).getByRole('button', { name: 'Close the transitions' }))
    expect(rowEls().some((r) => r.className.includes(' compact'))).toBe(false)
  })
})
