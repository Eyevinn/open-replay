import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Doc = Record<string, unknown> & { id: string }
const srv = vi.hoisted(() => ({
  clips: [] as Doc[],
  playlists: [] as Doc[],
  calls: [] as { method: string; path: string; json?: unknown }[],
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
    if (method !== 'GET') srv.calls.push({ method, path, json: init?.json })
    if (method === 'GET') {
      if (path.startsWith('/clips?')) return srv.clips
      if (path.startsWith('/playlists?')) return srv.playlists
      if (path.startsWith('/groups/g1/playback/playlist')) return { running: false }
      return []
    }
    if (path.startsWith('/groups/g1/playback/playlist')) return { running: true, state: 'running', playlistId: 'p1', index: 0 }
    return {}
  }
  return { api, ApiError, API_URL: 'http://api.test' }
})

import type { ReplayView } from '../lib/replayV3/types'
import type { Clip, Playlist } from '../model'
import { actions, loadLibrary, useData } from '../state/store'
import { OutputPanel } from './OutputPanel'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'
import type { PlaylistCtl } from './usePlaylistCtl'
import { usePlaylistCtl } from './usePlaylistCtl'
import { useOutputSettings } from './useOutputSettings'
import { useClipping } from './useClipping'

const NS = (s: number) => (1_000_000_000_000n + BigInt(Math.round(s * 1000)) * 1_000_000n).toString()
const inst = (s: number) => ({ t: NS(s), utc: null })
const clip = { id: 'clip:1', groupId: 'g1', number: 1, name: 'Kickflip', streamId: 'cam-1', inT: NS(10), outT: NS(14), at: 0, durationMs: 4000, tags: [] } as Clip
const viewOf = (motion: Partial<ReplayView['motion']>, frameNs: number | null = 40_000_000): ReplayView => ({ ...makeView({ motion }), grid: { outputFrameNs: frameNs, sourceFrameNs: null } })
const cued = (frameNs?: number) => viewOf({ cue: { in: inst(10), out: inst(15), endAction: 'freeze' }, speed: 0, live: false, cursor: { at: inst(10), frame: null } }, frameNs)
const playing = (speed = 1, frameNs?: number) => viewOf({ cue: { in: inst(10), out: inst(15), endAction: 'freeze' }, speed, live: false, cursor: { at: inst(11), frame: null } }, frameNs)

const plDoc = (extra: Partial<Playlist> = {}): Playlist => ({ id: 'p1', name: 'List', groupId: 'g1', items: [{ clipId: 'clip:1', speed: 1, audio: true }, { clipId: 'clip:2', speed: 1, audio: true }], autoPlay: true, endAction: 'freeze', ...extra })
const ctlOf = (open: Playlist | null, over: Partial<PlaylistCtl> & { playingPl?: Playlist | null } = {}) => {
  const { playingPl, ...rest } = over
  const c = { open, isPlaying: () => false, now: null, ...rest } as unknown as PlaylistCtl
  // The run's playlist: the open one when `isPlaying` says so, or `playingPl`.
  c.playing = playingPl !== undefined ? playingPl : c.isPlaying(open as Playlist) ? open : null
  c.runNow = c.playing ? (rest.runNow ?? c.now) : null
  return c
}

type Prv = { view: ReplayView; open: Clip | null } | null
function setup(
  v: ReplayView,
  { open = clip, playlist = null, tab = 'clips', prv = null, runOnAir = true }: { open?: Clip | null; playlist?: PlaylistCtl | null; tab?: 'clips' | 'playlist'; prv?: Prv; runOnAir?: boolean } = {},
) {
  const { client, send } = fakeReplayClient(v)
  const r = render(<OutputPanel client={client} view={v} clipping={{ open }} playlist={playlist} tab={tab} prv={prv} runOnAir={runOnAir} />)
  return { send, ...r }
}
const select = () => screen.getByLabelText('At clip end') as HTMLSelectElement
const field = () => screen.getByLabelText('Seconds after') as HTMLInputElement
const kept = () => JSON.parse(localStorage.getItem('open-replay-studio.v2') ?? '{}').settings ?? {}
const cell = (id: string) => document.getElementById(id)!

beforeEach(() => {
  localStorage.clear()
  srv.calls.length = 0
  srv.clips = []
  srv.playlists = []
  resetOverlays()
  actions.updateSettings({ clipEndAction: undefined, framesAfter: undefined })
})
afterEach(cleanup)

describe('the Output panel', () => {
  it('has the heading Output only, with no ON AIR light', () => {
    const r = setup(viewOf({}))
    expect(r.container.querySelector('.phead h2')!.textContent).toBe('Output')
    expect(r.container.querySelector('.phead')!.textContent).toBe('Output')
    expect(screen.queryByText(/ON AIR/i)).toBeNull()
  })

  it('shows the export queue (#192) under the playout row, empty at first', () => {
    const r = setup(viewOf({}))
    const queue = r.container.querySelector('.exq')!
    expect(queue.textContent).toContain('Exports')
    expect(queue.textContent).toContain('No exports yet.')
    expect(r.container.querySelector('.ugrid')!.nextElementSibling).toBe(queue)
  })

  it('offers exactly Hold last frame, Back to live and Loop, with Hold the default and 1 second after', () => {
    setup(viewOf({}))
    expect([...select().options].map((o) => o.textContent)).toEqual(['Hold last frame', 'Back to live', 'Loop'])
    expect(select().value).toBe('freeze')
    expect(field().value).toBe('1')
    expect(field().min).toBe('0')
    expect(field().max).toBe('10')
    expect(field().step).toBe('0.1')
  })

  it('shows the open clip cued in amber, then playing', () => {
    const a = setup(cued())
    expect(cell('uQ').textContent).toBe('Kickflip')
    expect(cell('uQ').className).toContain('cued')
    expect(cell('uP').textContent).toBe('–')
    a.unmount()
    setup(playing())
    expect(cell('uQ').textContent).toBe('–')
    expect(cell('uQ').className).not.toContain('cued')
    expect(cell('uP').textContent).toBe('Kickflip') // the clip name only: no speed readout
  })

  it('stores the end action for a single clip and sends nothing while the clip is only cued', () => {
    const { send } = setup(cued())
    fireEvent.change(select(), { target: { value: 'loop' } })
    expect(kept().clipEndAction).toBe('loop')
    expect(send).not.toHaveBeenCalled()
    expect(srv.calls).toEqual([])
  })

  it('re-sends play with the current speed and the new end_action and until while a clip plays', () => {
    const { send } = setup(playing(0.5))
    fireEvent.change(select(), { target: { value: 'live' } })
    expect(send).toHaveBeenCalledWith({ cmd: 'play', speed: 0.5, until: { t: NS(15) }, end_action: 'live' }) // Out 14 s + 1 s after
    fireEvent.change(field(), { target: { value: '0.4' } })
    expect(send).toHaveBeenLastCalledWith({ cmd: 'play', speed: 0.5, until: { t: NS(14.4) }, end_action: 'live' })
  })

  it('stores Seconds after in whole frames, 25 fps: 0.4 s is 10 frames, and the field is not rewritten while typing', () => {
    setup(cued())
    fireEvent.change(field(), { target: { value: '0.43' } })
    expect(kept().framesAfter).toBe(11)
    expect(field().value).toBe('0.43')
    fireEvent.blur(field())
    expect(field().value).toBe('0.4')
    fireEvent.change(field(), { target: { value: '99' } })
    expect(kept().framesAfter).toBe(250)
    fireEvent.blur(field())
    expect(field().value).toBe('10')
  })

  it('counts at the group rate: 50 fps, and 29.97 fps still defaults to one second', () => {
    const a = setup(cued(20_000_000))
    expect(field().value).toBe('1')
    fireEvent.change(field(), { target: { value: '0.4' } })
    expect(kept().framesAfter).toBe(20)
    a.unmount()
    actions.updateSettings({ framesAfter: undefined })
    setup(cued(33_366_667))
    expect(field().value).toBe('1')
    fireEvent.change(field(), { target: { value: '1.1' } })
    expect(kept().framesAfter).toBe(33)
  })

  it('keeps both settings across a reload', async () => {
    setup(cued())
    fireEvent.change(select(), { target: { value: 'loop' } })
    fireEvent.change(field(), { target: { value: '2.5' } })
    vi.resetModules()
    const again = await import('../state/store')
    const { result } = renderHook(() => again.useData().settings)
    expect(result.current.clipEndAction).toBe('loop')
    expect(result.current.framesAfter).toBe(63)
  })

  it('cues a clip with Out plus Seconds after and the stored end action', async () => {
    srv.clips = [{ id: 'clip:1', groupId: 'g1', number: 1, name: 'Kickflip', streamId: 'cam-1', inT: NS(10), outT: NS(14), utcMs: 0, tags: [], rev: 'r' }]
    await loadLibrary()
    actions.updateSettings({ clipEndAction: 'loop', framesAfter: 38 }) // 1.52 s at 25 fps
    const v = cued()
    const { client, send } = fakeReplayClient(v)
    const { result } = renderHook(() => useClipping('g1', client, () => 'cam-1', { view: v }))
    await vi.waitFor(() => expect(result.current.clips.length).toBe(1))
    await act(() => result.current.openClip(result.current.clips[0]!))
    expect(send).toHaveBeenCalledWith({ cmd: 'cue', in: { t: NS(10) }, out: { t: (BigInt(NS(14)) + 1_520_000_000n).toString() }, end_action: 'loop' })
  })
})

describe('a playlist', () => {
  it('edits the playlist end action on the server, not the browser setting', async () => {
    const { send } = setup(playing(), { playlist: ctlOf(plDoc({ endAction: 'live' })), tab: 'playlist' })
    expect(select().value).toBe('live')
    fireEvent.change(select(), { target: { value: 'loop' } })
    await vi.waitFor(() => expect(srv.calls).toEqual([{ method: 'PATCH', path: '/playlists/p1', json: { endAction: 'loop' } }]))
    expect(kept().clipEndAction).toBeUndefined()
    expect(send).not.toHaveBeenCalled()
  })

  it('shows the single-clip setting on the Clips tab even with a playlist open', () => {
    setup(viewOf({}), { playlist: ctlOf(plDoc({ endAction: 'loop' })), tab: 'clips' })
    expect(select().value).toBe('freeze')
  })

  describe('while a run goes', () => {
    beforeEach(async () => {
      srv.clips = [
        { id: 'clip:1', groupId: 'g1', number: 1, name: 'First', streamId: 'cam-1', inT: NS(1), outT: NS(2), utcMs: 0, tags: [], rev: 'r' },
        { id: 'clip:2', groupId: 'g1', number: 2, name: 'Second', streamId: 'cam-1', inT: NS(3), outT: NS(4), utcMs: 0, tags: [], rev: 'r' },
      ]
      await loadLibrary()
    })
    const run = (now: number, endAction: Playlist['endAction']) => ctlOf(plDoc({ endAction }), { isPlaying: () => true, now })
    it('shows the next entry in normal colour and the entry playing', () => {
      setup(viewOf({ live: false, speed: 1 }), { open: null, playlist: run(0, 'freeze'), tab: 'clips' })
      expect(cell('uQ').textContent).toBe('Second')
      expect(cell('uQ').className).not.toContain('cued')
      expect(cell('uP').textContent).toBe('First')
    })
    it('names the entry of the playing playlist while another playlist is open in the tab (#213)', () => {
      const other = plDoc({ id: 'p2', name: 'Other', items: [] } as Partial<Playlist>)
      const c = ctlOf(other, { isPlaying: (p: Playlist) => p.id === 'p1', playingPl: plDoc(), runNow: 0 } as never)
      setup(viewOf({ live: false, speed: 1 }), { open: null, playlist: c, tab: 'playlist' })
      expect(cell('uP').textContent).toBe('First')
      expect(cell('uQ').textContent).toBe('Second')
    })
    it('a run on PRV is not on air: Playing clip is a dash and Cued still shows the next entry', () => {
      setup(viewOf({ live: false, speed: 1 }), { open: null, playlist: run(0, 'freeze'), tab: 'clips', runOnAir: false })
      expect(cell('uQ').textContent).toBe('Second')
      expect(cell('uP').textContent).toBe('–')
    })
    it('wraps to the first entry after the last with Loop, else shows a dash', () => {
      const a = setup(viewOf({ live: false, speed: 1 }), { open: null, playlist: run(1, 'loop') })
      expect(cell('uQ').textContent).toBe('First')
      a.unmount()
      setup(viewOf({ live: false, speed: 1 }), { open: null, playlist: run(1, 'freeze') })
      expect(cell('uQ').textContent).toBe('–')
    })
  })

  it('a change of "At clip end" during a run is saved on the playlist, sends no command of its own, and Cued follows the saved value (#138)', async () => {
    srv.clips = [
      { id: 'clip:1', groupId: 'g1', number: 1, name: 'First', streamId: 'cam-1', inT: NS(1), outT: NS(2), utcMs: 0, tags: [], rev: 'r' },
      { id: 'clip:2', groupId: 'g1', number: 2, name: 'Second', streamId: 'cam-1', inT: NS(3), outT: NS(4), utcMs: 0, tags: [], rev: 'r' },
    ]
    await loadLibrary()
    srv.playlists = [plDoc() as unknown as Doc]
    await loadLibrary()
    const v = viewOf({ live: false, speed: 1 })
    const run = (endAction: Playlist['endAction']) => ctlOf(plDoc({ endAction }), { isPlaying: () => true, now: 1 })
    const { send, rerender } = setup(v, { open: null, playlist: run('freeze') })
    expect(cell('uQ').textContent).toBe('–')
    fireEvent.change(select(), { target: { value: 'loop' } })
    await vi.waitFor(() => expect(srv.calls).toEqual([{ method: 'PATCH', path: '/playlists/p1', json: { endAction: 'loop' } }]))
    expect(send).not.toHaveBeenCalled() // the API passes it to the run; a play from here would be a second command
    const { client } = fakeReplayClient(v)
    rerender(<OutputPanel client={client} view={v} clipping={{ open: null }} playlist={run('loop')} tab="clips" prv={null} runOnAir />)
    expect(cell('uQ').textContent).toBe('First')
  })

  it('sends Seconds after (frames x frame ns) with Play playlist', async () => {
    srv.playlists = [plDoc() as unknown as Doc]
    await loadLibrary()
    const { result } = renderHook(() => {
      const after = useOutputSettings(20_000_000) // 50 fps
      useData()
      return { after, ctl: usePlaylistCtl('g1', { ensureOne: false, secondsAfter: after.seconds }) }
    })
    act(() => void result.current.after.setSeconds(0.4))
    await vi.waitFor(() => expect(result.current.ctl.open?.id).toBe('p1'))
    act(() => result.current.ctl.play())
    await vi.waitFor(() => expect(srv.calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(srv.calls.find((c) => c.method === 'PUT')).toEqual({ method: 'PUT', path: '/groups/g1/playback/playlist?player=a', json: { playlistId: 'p1', program: true, secondsAfter: 0.4 } })
  })
})

describe('the Output panel follows the roles (#106)', () => {
  const clip2 = { ...clip, id: 'clip:2', name: 'Heelflip', inT: NS(20), outT: NS(24) } as Clip
  const cue2 = (speed: number) => viewOf({ cue: { in: inst(20), out: inst(25), endAction: 'freeze' }, speed, live: false, cursor: { at: inst(20), frame: null } })
  const live = () => viewOf({ live: true, speed: 1 })

  it('a clip playing on PGM, then PGM back to live: Playing clip clears', () => {
    const a = setup(playing(), { prv: { view: live(), open: null } })
    expect(cell('uP').textContent).toBe('Kickflip')
    a.unmount()
    setup(live(), { prv: { view: live(), open: null } })
    expect(cell('uP').textContent).toBe('–')
    expect(cell('uQ').textContent).toBe('–')
  })

  it('a clip cued on PGM is Cued in amber, and playing it moves the name to Playing clip', () => {
    const a = setup(cued())
    expect(cell('uQ').textContent).toBe('Kickflip')
    expect(cell('uQ').className).toContain('cued')
    expect(cell('uP').textContent).toBe('–')
    a.unmount()
    setup(playing())
    expect(cell('uQ').textContent).toBe('–')
    expect(cell('uP').textContent).toBe('Kickflip')
  })

  it('a clip cued on PRV only shows as Cued; Playing clip stays a dash', () => {
    setup(live(), { open: null, prv: { view: cued(), open: clip } })
    expect(cell('uQ').textContent).toBe('Kickflip')
    expect(cell('uQ').className).toContain('cued')
    expect(cell('uP').textContent).toBe('–')
  })

  it('a clip cued on both screens: PGM wins', () => {
    setup(cue2(0), { open: clip2, prv: { view: cued(), open: clip } })
    expect(cell('uQ').textContent).toBe('Heelflip')
  })

  it('a clip playing on PRV is on neither cell', () => {
    setup(live(), { open: null, prv: { view: playing(), open: clip } })
    expect(cell('uQ').textContent).toBe('–')
    expect(cell('uP').textContent).toBe('–')
  })

  it('after a Take the cells follow the roles', () => {
    const before = { open: clip2, prv: { view: cued(), open: clip } as Prv }
    const a = setup(cue2(1), before) // Heelflip plays on PGM, Kickflip is cued on PRV
    expect(cell('uP').textContent).toBe('Heelflip')
    expect(cell('uQ').textContent).toBe('Kickflip')
    a.unmount()
    // The Take: PRV's player is now PGM and the other way round.
    setup(cued(), { open: clip, prv: { view: cue2(1), open: clip2 } })
    expect(cell('uP').textContent).toBe('–') // Kickflip is only cued on the program now
    expect(cell('uQ').textContent).toBe('Kickflip')
  })
})
