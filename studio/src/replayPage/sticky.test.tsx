import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Angles } from './Angles'
import { stickyFor, type StickyInput } from './stickyLogic'
import { NO_STICKY, switchCamera, switchPrvClip, type Sticky } from './anglesLogic'
import { resetOverlays } from './overlays/overlayStore'
import * as replayApi from '../lib/replayApi'
import type { Clip, Playlist } from '../model'

vi.mock('../components/WhepVideo', () => ({ WhepVideo: ({ url }: { url: string }) => <video data-url={url} /> }))
vi.mock('./overlays', async (orig) => ({ ...(await orig<typeof import('./overlays')>()), toast: vi.fn() }))
import { toast } from './overlays'
import { stripFor } from './testStrip'

const sources = [
  { index: 0, label: 'Camera 1' },
  { index: 1, label: 'Camera 2' },
  { index: 2, label: 'Camera 3' },
]
const calls: string[] = []
const saved: string[] = []

beforeEach(() => {
  calls.length = 0
  saved.length = 0
  vi.spyOn(replayApi, 'cutToProgram').mockImplementation(async (_g, i) => (calls.push(`cut ${i}`), { program: i }))
  vi.mocked(toast).mockClear()
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.restoreAllMocks()
})

const save = (what: string) => (i: number) => void saved.push(`${what} ${i}`)
const entry = (camera: number | null): Sticky => ({ clip: null, entry: { clip: 'Clip 3', playlist: 'Goals', camera, save: save('entry') } })
const clip = (where: 'prv' | 'pgm' | 'cursor', camera: number | null, recue?: (i: number) => Promise<unknown>): Sticky => ({ entry: null, clip: { name: 'Clip 5', camera, where, save: save('clip'), recue } })
const tile = (i: number) => screen.getByTestId(`angle-${i}`)
const key = (k: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))

describe('a playlist entry playing on PGM (owner decision on #57: save only)', () => {
  it('saves the entry camera, leaves the picture alone and says it applies from the next play', async () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} sticky={entry(0)} />)
    fireEvent.click(tile(2))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Clip 3 in Goals: Camera 3, from the next play'))
    expect(saved).toEqual(['entry 2'])
    expect(calls).toEqual([]) // no cut: the playlist stays on air
    expect(tile(0).className).toContain('on')
    expect(tile(2).className).not.toContain('on')
  })

  it('does the same for a key, and also when that camera is the one the picture shows', async () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} sticky={entry(1)} />)
    key('1')
    await waitFor(() => expect(saved).toEqual(['entry 0']))
    expect(calls).toEqual([])
  })

  it('does nothing extra for the entry camera it already has', async () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} sticky={entry(1)} />)
    fireEvent.click(tile(1))
    await Promise.resolve()
    expect(saved).toEqual([])
    expect(calls).toEqual([])
    expect(toast).not.toHaveBeenCalled()
  })
})

describe('a clip on PGM, on its own clip player', () => {
  it('saves the clip camera and does not cut or cue', async () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={5} sticky={clip('pgm', 0)} />)
    fireEvent.click(tile(1))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Clip 5: Camera 2, from the next cue'))
    expect(saved).toEqual(['clip 1'])
    expect(calls).toEqual([])
  })
})

describe('a clip on PRV', () => {
  it('points the clip player at the new camera and does not change the clip\'s own camera', async () => {
    const recue = vi.fn(async () => {})
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} screen="prv" sticky={clip('prv', 0, recue)} />)
    fireEvent.click(tile(2))
    await waitFor(() => expect(recue).toHaveBeenCalledWith(2))
    expect(saved).toEqual([])
    expect(calls).toEqual([]) // PRV's flow is switched where it stands, not cut
  })

  it('lets the last of several quick clicks win, one request at a time', async () => {
    const order: string[] = []
    let release: () => void = () => {}
    const recue = vi.fn(async (i: number) => {
      order.push(`start ${i}`)
      if (i === 1) await new Promise<void>((r) => (release = r))
      order.push(`end ${i}`)
    })
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={3} screen="prv" sticky={clip('prv', 0, recue)} />)
    fireEvent.click(tile(1))
    await waitFor(() => expect(order).toEqual(['start 1']))
    fireEvent.click(tile(0)) // while the first is in flight
    fireEvent.click(tile(2))
    release()
    await waitFor(() => expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2']))
  })

  it('saves nothing when the cue is refused, and says why', async () => {
    const recue = vi.fn(async () => {
      throw new Error('409')
    })
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} screen="prv" sticky={clip('prv', 0, recue)} />)
    fireEvent.click(tile(1))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Could not show Clip 5 from Camera 2: 409'))
    expect(saved).toEqual([])
  })

  it('does nothing for the camera it is already showing', async () => {
    const recue = vi.fn(async () => {})
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={1} screen="prv" sticky={clip('prv', 0, recue)} />)
    fireEvent.click(tile(1))
    await Promise.resolve()
    expect(recue).not.toHaveBeenCalled()
  })
})

describe('a clip open in edit mode on the replay playhead', () => {
  it('cuts to the camera and saves it', async () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} sticky={clip('cursor', 0)} />)
    fireEvent.click(tile(2))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Clip 5: Camera 3'))
    expect(calls).toEqual(['cut 2'])
    expect(saved).toEqual(['clip 2'])
  })

  it('saves also when the camera is already on air', async () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={1} sticky={clip('cursor', 0)} />)
    fireEvent.click(tile(1))
    await waitFor(() => expect(saved).toEqual(['clip 1']))
    expect(calls).toEqual([])
  })
})

describe('nothing loaded', () => {
  it('only switches the picture, as before', async () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={0} sticky={NO_STICKY} />)
    fireEvent.click(tile(1))
    await waitFor(() => expect(calls).toEqual(['cut 1']))
    expect(saved).toEqual([])
    expect(toast).not.toHaveBeenCalled()
  })
})

describe('switchCamera and switchPrvClip', () => {
  const cut = vi.fn(async () => {})
  it('cuts only when the camera is not on program', async () => {
    expect(await switchCamera('g', sources[0]!, 0, NO_STICKY, { cut })).toEqual({ toast: null, cut: false })
    expect(cut).not.toHaveBeenCalled()
    expect(await switchCamera('g', sources[1]!, 0, NO_STICKY, { cut })).toEqual({ toast: null, cut: true })
    expect(cut).toHaveBeenCalledWith('g', 1)
  })
  it('lets the entry win over the clip', async () => {
    const both: Sticky = { entry: entry(0).entry, clip: clip('cursor', 0).clip }
    const r = await switchCamera('g', sources[1]!, 0, both, { cut })
    expect(r.toast).toBe('Clip 3 in Goals: Camera 2, from the next play')
    expect(saved).toEqual(['entry 1'])
  })
  it('switchPrvClip changes the angle without saving it', async () => {
    const recue = vi.fn(async () => {})
    expect(await switchPrvClip(sources[1]!, clip('prv', 0, recue).clip!)).toEqual({ toast: null })
    expect(recue).toHaveBeenCalledWith(1)
    expect(saved).toEqual([])
  })
})

describe('stickyFor', () => {
  const T = '1000000000000000000'
  const c = (n: number, streamId: string): Clip => ({ id: `clip:${n}`, groupId: 'g', number: n, name: `Clip ${n}`, streamId, inT: T, outT: T, at: 0, durationMs: 0, tags: [] })
  const pl = (items: Playlist['items']): Playlist => ({ id: 'pl:1', name: 'Goals', groupId: 'g', items, autoPlay: false, endAction: 'freeze' })
  const item = (clipId: string, streamId?: string): Playlist['items'][number] => ({ clipId, speed: 1, audio: true, ...(streamId ? { streamId } : {}) })
  const ids = ['cam-a', 'cam-b', 'cam-c']
  const sets = { clip: vi.fn(), item: vi.fn() }
  const base = (over: Partial<StickyInput> = {}): StickyInput => ({
    screen: 'pgm',
    indexOf: (s) => ids.indexOf(s) < 0 ? null : ids.indexOf(s),
    streamIdOf: (i) => ids[i] ?? null,
    playlist: null,
    clips: [c(1, 'cam-a'), c(2, 'cam-b')],
    prvClip: null,
    pgmClip: null,
    editClip: null,
    save: sets,
    recuePrv: vi.fn(async () => {}),
    ...over,
  })
  beforeEach(() => (sets.clip.mockClear(), sets.item.mockClear()))

  it('is empty with nothing loaded', () => expect(stickyFor(base())).toEqual(NO_STICKY))

  it('reads a playing entry: the entry camera wins over the clip camera, and it saves on the playlist at the playing index', () => {
    const s = stickyFor(base({ playlist: { open: pl([item('clip:1'), item('clip:2', 'cam-c')]), now: 1 }, editClip: c(1, 'cam-a') }))
    expect(s.clip).toBeNull()
    expect(s.entry).toMatchObject({ clip: 'Clip 2', playlist: 'Goals', camera: 2 })
    s.entry!.save(0)
    expect(sets.item).toHaveBeenCalledWith('pl:1', 1, 'cam-a')
  })

  it('has no entry when the playlist is not running', () => {
    expect(stickyFor(base({ playlist: { open: pl([item('clip:1')]), now: null } }))).toEqual(NO_STICKY)
  })

  it('PGM: a clip on PGM player is saved only; one in edit mode is cut to', () => {
    expect(stickyFor(base({ pgmClip: c(1, 'cam-a') })).clip).toMatchObject({ where: 'pgm', camera: 0 })
    expect(stickyFor(base({ editClip: c(2, 'cam-b') })).clip).toMatchObject({ where: 'cursor', camera: 1 })
  })

  it('PRV: the clip on PRV comes first, and PGM\'s own clip never counts', async () => {
    const recuePrv = vi.fn(async () => {})
    const s = stickyFor(base({ screen: 'prv', prvClip: c(2, 'cam-b'), pgmClip: c(1, 'cam-a'), playlist: { open: pl([item('clip:1')]), now: 0 }, recuePrv }))
    expect(s.entry).toBeNull()
    expect(s.clip).toMatchObject({ where: 'prv', camera: 1 })
    await s.clip!.recue!(2)
    expect(recuePrv).toHaveBeenCalledWith(expect.objectContaining({ id: 'clip:2' }), 'cam-c')
    s.clip!.save(2)
    expect(sets.clip).toHaveBeenCalledWith('clip:2', 'cam-c')
    expect(stickyFor(base({ screen: 'prv', pgmClip: c(1, 'cam-a') }))).toEqual(NO_STICKY)
  })

  it('PRV: a playlist entry playing on PRV\'s own flow is saved only, as on PGM, and PGM\'s clip and edit clip stay out of it (ADR-0013)', () => {
    const s = stickyFor(base({ screen: 'prv', playlist: { open: pl([item('clip:1'), item('clip:2', 'cam-c')]), now: 1 }, pgmClip: c(1, 'cam-a'), editClip: c(2, 'cam-b') }))
    expect(s.clip).toBeNull()
    expect(s.entry).toMatchObject({ clip: 'Clip 2', playlist: 'Goals', camera: 2 })
    expect(stickyFor(base({ screen: 'prv', editClip: c(2, 'cam-b') }))).toEqual(NO_STICKY)
  })

  it('a camera that is not in the group reads as no camera', () => {
    expect(stickyFor(base({ pgmClip: c(1, 'gone') })).clip?.camera).toBeNull()
  })
})

describe('the outlined tile while a clip player is on program', () => {
  const CLIP_PLAYER = 3 // after the cameras 0 to 2: a clip player's input is not a camera tile
  const on = () => [0, 1, 2].filter((i) => tile(i).className.split(' ').includes('on'))

  it('outlines the camera the loaded clip is shown from', () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={CLIP_PLAYER} screen="prv" sticky={clip('prv', 1)} />)
    expect(on()).toEqual([1])
  })

  it('moves the outline to the next clip\'s camera, also after an angle was clicked on the one before', async () => {
    const recue = vi.fn(async () => {})
    const view = render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={CLIP_PLAYER} screen="prv" sticky={clip('prv', 0, recue)} />)
    expect(on()).toEqual([0])
    fireEvent.click(tile(2)) // changes the angle of clip 1: outlined at once, before the poll
    await waitFor(() => expect(recue).toHaveBeenCalledWith(2))
    expect(on()).toEqual([2])
    // The next clip is loaded, from camera 1: the click's leftover must not keep camera 2 outlined.
    view.rerender(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={CLIP_PLAYER} screen="prv" sticky={{ entry: null, clip: { name: 'Clip 6', camera: 1, where: 'prv', save: save('clip'), recue } }} />)
    expect(on()).toEqual([1])
  })

  it('outlines the camera of the playlist entry that is playing, and follows it to the next entry', () => {
    const view = render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={CLIP_PLAYER} sticky={entry(2)} />)
    expect(on()).toEqual([2])
    view.rerender(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={CLIP_PLAYER} sticky={{ clip: null, entry: { clip: 'Clip 4', playlist: 'Goals', camera: 0, save: save('entry') } }} />)
    expect(on()).toEqual([0])
  })

  it('leaves a camera the operator cut to outlined, whatever is still loaded', () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={2} screen="prv" sticky={clip('prv', 1)} />)
    expect(on()).toEqual([2])
  })

  it('does not take a clip that is only open on the playhead for the picture', () => {
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={2} sticky={clip('cursor', 0)} />)
    expect(on()).toEqual([2])
  })
})

describe('a playlist cued or playing on PRV: a camera click shows that camera live', () => {
  const T = '1000000000000000000'
  const c = (n: number, streamId: string): Clip => ({ id: `clip:${n}`, groupId: 'g', number: n, name: `Clip ${n}`, streamId, inT: T, outT: T, at: 0, durationMs: 0, tags: [] })
  const ids = ['cam-a', 'cam-b', 'cam-c']
  const input = (over: Partial<StickyInput> = {}): StickyInput => ({
    screen: 'prv',
    indexOf: (s) => (ids.indexOf(s) < 0 ? null : ids.indexOf(s)),
    streamIdOf: (i) => ids[i] ?? null,
    playlist: null,
    clips: [c(1, 'cam-a')],
    prvClip: null,
    pgmClip: null,
    editClip: null,
    save: { clip: vi.fn(), item: vi.fn() },
    recuePrv: vi.fn(async () => {}),
    ...over,
  })

  it('a clip cued from the playlist on PRV releases the playlist; a plain clip keeps the angle swap', () => {
    const release = vi.fn(async () => {})
    const fromPlaylist = stickyFor(input({ prvClip: c(1, 'cam-a'), prvFromPlaylist: true, releasePrv: release }))
    expect(fromPlaylist.clip).toBeNull()
    expect(fromPlaylist.playlistLive?.release).toBe(release)
    const plain = stickyFor(input({ prvClip: c(1, 'cam-a'), prvFromPlaylist: false, releasePrv: release }))
    expect(plain.playlistLive).toBeUndefined()
    expect(plain.clip?.where).toBe('prv')
  })

  it('a playlist running on PRV releases it, with or without a clip on the player', () => {
    const release = vi.fn(async () => {})
    expect(stickyFor(input({ prvRunning: true, releasePrv: release })).playlistLive).toBeDefined()
    expect(stickyFor(input({ prvRunning: true, prvClip: c(1, 'cam-a'), releasePrv: release })).clip).toBeNull()
  })

  it('PGM is not touched, and without a release function nothing changes', () => {
    const release = vi.fn(async () => {})
    expect(stickyFor(input({ screen: 'pgm', prvRunning: true, prvClip: c(1, 'cam-a'), prvFromPlaylist: true, releasePrv: release })).playlistLive).toBeUndefined()
    expect(stickyFor(input({ prvClip: c(1, 'cam-a'), prvFromPlaylist: true })).playlistLive).toBeUndefined()
  })

  const pl = (items: Playlist['items']): Playlist => ({ id: 'pl:1', name: 'Goals', groupId: 'g', items, autoPlay: false, endAction: 'freeze' })
  const entryItem = (clipId: string): Playlist['items'][number] => ({ clipId, speed: 1, audio: true })

  it('PGM: a playlist playing there, or a clip cued from the playlist, releases it; a plain clip on PGM and an idle PGM do not', () => {
    const release = vi.fn(async () => {})
    const playing = stickyFor(input({ screen: 'pgm', playlist: { open: pl([entryItem('clip:1')]), now: 0 }, releasePgm: release }))
    expect(playing.entry).toBeNull()
    expect(playing.playlistLive?.release).toBe(release)
    const cued = stickyFor(input({ screen: 'pgm', pgmClip: c(1, 'cam-a'), pgmFromPlaylist: true, releasePgm: release }))
    expect(cued.playlistLive?.release).toBe(release)
    expect(stickyFor(input({ screen: 'pgm', pgmClip: c(1, 'cam-a'), pgmFromPlaylist: false, releasePgm: release })).clip?.where).toBe('pgm')
    expect(stickyFor(input({ screen: 'pgm', releasePgm: release }))).toEqual(NO_STICKY)
    // Without the release function the old rule holds: the entry saves its camera only.
    expect(stickyFor(input({ screen: 'pgm', playlist: { open: pl([entryItem('clip:1')]), now: 0 } })).entry).not.toBeNull()
  })

  it('a click lets the playlist go first, then cuts PRV to the camera, and does not cue the clip again', async () => {
    const order: string[] = []
    const release = vi.fn(async () => void order.push('release'))
    const recue = vi.fn(async () => {})
    vi.mocked(replayApi.cutToProgram).mockImplementation(async (_g, i) => (order.push(`cut ${i}`), { program: i }))
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={3} screen="prv" sticky={{ entry: null, clip: null, playlistLive: { release } }} />)
    fireEvent.click(tile(2))
    await waitFor(() => expect(order).toEqual(['release', 'cut 2']))
    expect(recue).not.toHaveBeenCalled()
  })

  it('a refused release says so and shows nothing as cut', async () => {
    const release = vi.fn(async () => Promise.reject(new Error('Strom said no')))
    render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={3} screen="prv" sticky={{ entry: null, clip: null, playlistLive: { release } }} />)
    fireEvent.click(tile(1))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('Strom said no')))
    expect(calls).toEqual([])
  })
})

describe('an imported clip never gets a camera', () => {
  const T = '1000000000000000000'
  const imported: Clip = { id: 'clip:9', groupId: 'g', number: 9, name: 'Sting', streamId: 'file-9', inT: T, outT: T, at: 0, durationMs: 0, tags: [], imported: true }
  const camera: Clip = { ...imported, id: 'clip:1', name: 'Clip 1', streamId: 'cam-a', imported: undefined }
  const ids = ['cam-a', 'cam-b', 'cam-c']
  const saveClip = vi.fn()
  const saveItem = vi.fn()
  const input = (over: Partial<StickyInput> = {}): StickyInput => ({
    screen: 'pgm',
    indexOf: (s) => (ids.indexOf(s) < 0 ? null : ids.indexOf(s)),
    streamIdOf: (i) => ids[i] ?? null,
    playlist: null,
    clips: [imported],
    prvClip: null,
    pgmClip: null,
    editClip: null,
    save: { clip: saveClip, item: saveItem },
    recuePrv: vi.fn(async () => {}),
    ...over,
  })
  const show = (sticky: Sticky, program: number, screen: 'pgm' | 'prv' = 'pgm') => render(<Angles groupId="g" sources={sources} strip={stripFor(sources)} program={program} screen={screen} sticky={sticky} />)
  beforeEach(() => {
    saveClip.mockClear()
    saveItem.mockClear()
  })

  it('on PGM\'s clip player: the picture stays, nothing is saved and a toast says why, for a click and a key', async () => {
    show(stickyFor(input({ pgmClip: imported })), 5)
    fireEvent.click(tile(1))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Sting is imported: it has no camera'))
    vi.mocked(toast).mockClear()
    key('3')
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Sting is imported: it has no camera'))
    expect(saveClip).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(tile(1).className).not.toContain('on')
  })

  it('as a playlist entry on PGM with nothing to release: nothing is saved and a toast says why', async () => {
    const open: Playlist = { id: 'pl:1', name: 'Goals', groupId: 'g', items: [{ clipId: imported.id, speed: 1, audio: true }], autoPlay: false, endAction: 'freeze' }
    show(stickyFor(input({ playlist: { open, now: 0 } })), 5)
    fireEvent.click(tile(1))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Sting is imported: it has no camera'))
    expect(saveItem).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it('in edit mode: a plain cut, with nothing saved, also for the camera already on air', async () => {
    show(stickyFor(input({ editClip: imported })), 0)
    fireEvent.click(tile(2))
    await waitFor(() => expect(calls).toEqual(['cut 2']))
    fireEvent.click(tile(2))
    await Promise.resolve()
    expect(saveClip).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('on PRV: the clip is released and the camera goes live, never cued from that camera', async () => {
    const release = vi.fn(async () => void calls.push('release'))
    const recue = vi.fn(async () => {})
    show(stickyFor(input({ screen: 'prv', prvClip: imported, releasePrv: release, recuePrv: recue })), 5, 'prv')
    fireEvent.click(tile(1))
    await waitFor(() => expect(calls).toEqual(['release', 'cut 1']))
    expect(recue).not.toHaveBeenCalled()
    expect(saveClip).not.toHaveBeenCalled()
  })

  it('on PRV without a release: no cue from a camera either', () => {
    expect(stickyFor(input({ screen: 'prv', prvClip: imported }))).toEqual(NO_STICKY)
  })

  it('a camera clip on PRV keeps the angle swap', () => {
    const release = vi.fn(async () => {})
    const s = stickyFor(input({ screen: 'prv', prvClip: camera, releasePrv: release }))
    expect(s.playlistLive).toBeUndefined()
    expect(s.clip?.where).toBe('prv')
  })
})
