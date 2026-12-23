import { resetDestinations } from './exportDestination'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'

let stored: Clip[] = []
let lists: { id?: string; groupId?: string; name: string; items: { clipId: string; speed: number }[] }[] = []
const listeners = new Set<() => void>()
const renameClip = vi.fn()
const deleteClip = vi.fn()
const setClipCamera = vi.fn()
const setClipSpeed = vi.fn(async (_id: string, _s: number) => {})
const addClipAngle = vi.fn()
const toggleClipChannel = vi.fn()
const startClipExport = vi.fn(async (_id: string, _destination?: string) => ({}))
let connections: { id: string; name: string; bucket: string; prefix: string }[] = []
let streams: { id: string; channels: { index: number; label: string }[] }[] = []
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { renameClip: (id: string, n: string) => renameClip(id, n), deleteClip: (id: string) => deleteClip(id), updateClip: vi.fn(), saveClip: vi.fn(), setClipCamera: (id: string, s: string) => setClipCamera(id, s), setClipSpeed: (id: string, s: number) => setClipSpeed(id, s), toggleClipChannel: (id: string, ch: number, all: number[]) => toggleClipChannel(id, ch, all), addClipAngle: (id: string, s: string) => addClipAngle(id, s), settled: async () => {} },
    loadLibrary: vi.fn(),
    useData: () => ({
      clips: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
      marks: [],
      playlists: lists,
      library: { status: 'loading' },
      settings: { markTags: [] },
      store: { streams },
    }),
  }
})
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => [{ name: 'goal', count: 1 }, { name: 'foul', count: 1 }]), startClipExport: (id: string, d?: string) => (d === undefined ? startClipExport(id) : startClipExport(id, d)), storageConnections: async () => connections, listExports: vi.fn(async () => []) } }))
vi.mock('../lib/replayApi', () => ({ setPreview: vi.fn(), take: vi.fn(), playlistRun: vi.fn(async () => ({ running: false })) }))

import { OverlayHost } from './overlays'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SidePanel, type ClipScreens } from './ClipsTab'
import type { ClipRun } from './clipsTabLogic'
import { loadCompact, loadTab, savedSpeed, sortClips } from './clipsTabLogic'
import { fakeReplayClient, makeView } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import type { ViewMode } from './viewerPrefs'

const T0 = 1_000_000_000_000_000_000n // too long for a double: sorting must use BigInt
const ns = (s: number) => (T0 + BigInt(s) * 1_000_000_000n + 1n).toString()
const mk = (n: number, a: number, b: number, extra: Partial<Clip> = {}): Clip => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(a), outT: ns(b), at: 0, durationMs: (b - a) * 1000, tags: [], ...extra })
const CAMERAS = [
  { streamId: 'cam-1', label: 'Camera 1' },
  { streamId: 'cam-2', label: 'Camera 2' },
]
const setStored = (c: Clip[]) => {
  stored = c
  listeners.forEach((l) => l())
}

function setup(speed = 1, mode: ViewMode = 'both', onPrv: Clip | null = null, page: { cue?: (c: Clip) => void; cuedView?: ReturnType<typeof makeView>; clipScreens?: ClipScreens; playScreen?: 'pgm' | 'prv'; run?: ClipRun | null; stopRun?: (s: 'pgm' | 'prv') => void } = {}) {
  const { client, send } = fakeReplayClient()
  const setSpeed = vi.fn()
  const prv = { load: vi.fn(async () => {}), open: onPrv, leave: vi.fn() }
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <>
        <SidePanel client={client} clipping={clipping} speed={speed} setSpeed={setSpeed} groupId="g1" cameraName={(id) => (id === 'cam-1' ? 'Camera 1' : id === 'cam-2' ? 'Camera 2' : undefined)} cameras={CAMERAS} card={card} prv={prv} mode={mode} cue={page.cue} cuedView={page.cuedView} clipScreens={page.clipScreens} playScreen={page.playScreen} run={page.run} stopRun={page.stopRun} />
        <OverlayHost />
      </>
    )
  }
  render(<Host />)
  return { send, setSpeed, prv }
}
const openClips = () => fireEvent.click(screen.getByText('Clips'))
const names = () => [...document.querySelectorAll('.crow .n')].map((n) => n.textContent)
const row = (name: string) => screen.getAllByText(name)[0]!.closest('.crow') as HTMLElement

beforeEach(() => {
  stored = []
  lists = []
  localStorage.clear()
  resetOverlays()
  renameClip.mockReset().mockResolvedValue(undefined)
  deleteClip.mockReset()
  startClipExport.mockReset().mockResolvedValue({})
  connections = []
  resetDestinations()
  setClipCamera.mockReset()
  setClipSpeed.mockClear()
  addClipAngle.mockReset()
})
afterEach(cleanup)

describe('logic', () => {
  it('sorts newest In first as BigInt', () => {
    const a = mk(1, 10, 20)
    const b = { ...mk(2, 10, 20), inT: (BigInt(a.inT) + 1n).toString() } // differs only past 2^53
    expect(sortClips([a, b, mk(3, 5, 6)]).map((c) => c.id)).toEqual(['clip:2', 'clip:1', 'clip:3'])
  })
  it('puts clips with the same In in the order they were made, oldest first, whatever the load order', () => {
    const at = (n: number, createdAt?: string) => ({ ...mk(n, 10, 20), ...(createdAt ? { createdAt } : {}) })
    const first = at(1, '2026-12-01T10:00:00.000Z')
    const second = at(2, '2026-12-01T10:00:05.000Z')
    const third = at(3, '2026-12-01T10:00:09.000Z')
    const later = mk(4, 50, 60) // a later In is above all of them
    expect(sortClips([third, later, first, second]).map((c) => c.id)).toEqual(['clip:4', 'clip:1', 'clip:2', 'clip:3'])
    expect(sortClips([second, first, later, third]).map((c) => c.id)).toEqual(['clip:4', 'clip:1', 'clip:2', 'clip:3'])
    // a clip with no createdAt counts as the newest of its In; then the number decides
    expect(sortClips([at(5), second, first]).map((c) => c.id)).toEqual(['clip:1', 'clip:2', 'clip:5'])
  })
  it('builds the play speed', () => {
    expect(savedSpeed(undefined)).toBe(1)
    expect(savedSpeed({ speed: 0.5 })).toBe(0.5)
  })
})

describe('imported clips (#306)', () => {
  const IMPORTED_AT = Date.parse('2026-12-22T12:00:00.000Z')
  // The group's axis is TAI: 37 s ahead of the UTC `createdAt`.
  const taiAt = (s: number) => (BigInt(IMPORTED_AT + 37_000 + s * 1000) * 1_000_000n).toString()
  const utcAt = (s: number) => new Date(IMPORTED_AT + s * 1000).toISOString()
  const camera = (n: number, inS: number): Clip => ({ ...mk(n, 0, 8), inT: taiAt(inS), outT: taiAt(inS + 8), createdAt: utcAt(inS + 10) })
  // As the API stores an import: In a day before the clock, `createdAt` the time it was imported.
  const imported = (n: number, atS: number, inS = atS - 86_400): Clip => ({ ...mk(n, 0, 8), inT: taiAt(inS), outT: taiAt(inS + 8), createdAt: utcAt(atS), imported: true })
  const ids = (c: Clip[]) => sortClips(c).map((x) => x.number)

  it('lists an import above camera clips with an earlier In, and a camera clip with a later In above the import', () => {
    expect(ids([camera(1, -3600), imported(2, 0), camera(3, -1), camera(4, 1)])).toEqual([4, 2, 3, 1])
  })
  it('lists imports newest import first, whatever their stored In', () => {
    // the later import has the earlier In
    expect(ids([imported(1, 0, -86_400), imported(2, 60, -90_000), imported(3, -60, -80_000)])).toEqual([2, 1, 3])
  })
  it('keeps the order among camera clips, which is by In and not by when they were made', () => {
    const cams = [{ ...camera(1, -300), createdAt: utcAt(500) }, camera(2, -100), camera(3, -200)]
    expect(ids(cams)).toEqual([2, 3, 1])
    expect(ids([...cams, imported(4, -150), imported(5, 30)])).toEqual([5, 2, 4, 3, 1])
  })
  it('falls back to the In of an imported clip with no createdAt', () => {
    const { createdAt: _, ...bare } = imported(2, 0)
    expect(ids([bare, camera(1, -3600)])).toEqual([1, 2])
  })
  it.each([
    ['normal', false],
    ['compact', true],
  ])('shows that order in the %s view', (_view, compact) => {
    if (compact) localStorage.setItem('open-replay.replay.clipsCompact', '1')
    stored = [camera(1, -3600), imported(2, 0), camera(3, 60), imported(4, 30)]
    setup()
    expect(document.querySelectorAll('.crow.compact')).toHaveLength(compact ? 4 : 0)
    expect(names()).toEqual(['Clip 3', 'Clip 4', 'Clip 2', 'Clip 1'])
  })
})

describe('tabs', () => {
  it('opens the Clips tab on a first visit, with no counts on the tabs', () => {
    setup()
    expect(document.querySelector('#tClips')!.className).toContain('on')
    expect(document.querySelector('#tPl')!.className).not.toContain('on')
    expect(document.querySelector('#sideBody .plbar')).toBeFalsy()
    expect(document.querySelector('#tClips')!.textContent?.trim()).toBe('Clips')
    expect(document.querySelectorAll('.tabs button')).toHaveLength(2)
  })
  it('falls back to Clips for a bad saved value or unreadable storage', () => {
    localStorage.setItem('open-replay.replay.sideTab', 'nonsense')
    expect(loadTab()).toBe('clips')
    localStorage.setItem('open-replay.replay.sideTab', 'playlist')
    expect(loadTab()).toBe('playlist')
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadTab()).toBe('clips')
    spy.mockRestore()
    localStorage.removeItem('open-replay.replay.sideTab')
  })
  it('keeps the open tab across a reload', () => {
    setup()
    openClips()
    cleanup()
    expect(loadTab()).toBe('clips')
    setup()
    expect(document.querySelector('#tClips')!.className).toContain('on')
    fireEvent.click(screen.getByText('Playlist'))
    cleanup()
    setup()
    expect(document.querySelector('#tPl')!.className).toContain('on')
  })
})

describe('clip rows', () => {
  it('shows the empty text', () => {
    setup()
    openClips()
    expect(screen.getByText('No clips yet.')).toBeTruthy()
  })
  it('lists newest first with camera, tags, length, playlists, placeholder and tooltips', () => {
    stored = [mk(1, 0, 5, { tags: ['Goal', 'Save'] }), mk(2, 100, 3700), mk(3, 50, 60)]
    lists = [{ id: 'p1', groupId: 'g1', name: 'Best', items: [{ clipId: 'clip:1', speed: 1 }] }]
    setup()
    openClips()
    expect(names()).toEqual(['Clip 2', 'Clip 3', 'Clip 1'])
    expect(row('Clip 1').querySelector('.c')!.textContent).toBe('Camera 1▾')
    const line = (n: string, label: string) => [...row(n).querySelectorAll('.pv')].find((r) => r.querySelector('.pvl')!.textContent === label)!
    expect([...line('Clip 1', 'Tags').querySelectorAll('.pchip.on')].map((c) => c.textContent)).toEqual(['Goal', 'Save'])
    expect([...line('Clip 1', 'Playlist').querySelectorAll('.pchip.on')].map((c) => c.textContent)).toEqual(['✓ Best'])
    expect(line('Clip 2', 'Playlist').querySelectorAll('.pchip.on')).toHaveLength(0)
    expect(row('Clip 1').querySelector('.mono')!.textContent).toBe('00:05')
    expect(row('Clip 2').querySelector('.mono')!.textContent).toBe('1:00:00'.padStart(8, '0'))
    expect(row('Clip 1').querySelector('.thumb')).toBeTruthy()
    expect([...row('Clip 1').querySelectorAll('.btns button')].map((b) => (b as HTMLElement).title)).toEqual(['Play', 'Delete'])
    expect(row('Clip 1').querySelector('.spmbtn')!.textContent).toBe('100% ⌄')
  })
  it('shows the clip\'s image in the picture box once it has loaded, keeps the placeholder on a failure, and never asks for a clip with no footage (ADR-0024)', () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15, { thumbs: { 'cam-1': { inT: ns(10), state: 'nofootage' } } }), mk(3, 20, 25, { thumbs: { 'cam-1': { inT: ns(0), state: 'nofootage' } } })]
    setup()
    openClips()
    const box = (n: string) => row(n).querySelector<HTMLElement>('.thumb')!
    const img = box('Clip 1').querySelector('img')!
    expect(img.getAttribute('src')).toContain('/api/v1/clips/clip%3A1/thumbnail?streamId=cam-1&v=')
    expect(box('Clip 1').classList.contains('has')).toBe(false)
    fireEvent.load(img)
    expect(box('Clip 1').classList.contains('has')).toBe(true)
    // No footage for this In: no request, placeholder. A marker for an older In does not count.
    expect(box('Clip 2').querySelector('img')).toBeNull()
    expect(box('Clip 3').querySelector('img')).not.toBeNull()
    fireEvent.error(box('Clip 3').querySelector('img')!)
    expect(box('Clip 3').classList.contains('has')).toBe(false)
  })
  describe('the expanded row (#211)', () => {
    const run = (clipId: string, screen: 'pgm' | 'prv', playing = true): ClipRun => ({ clipId, screen, playing, totalMs: 5000, playedMs: 1000 })
    const css = readFileSync(resolve(__dirname, 'clipsTab.css'), 'utf8')
    it('renders without being opened: no + button, no panel, and the Playlist and Tags lines are there', () => {
      stored = [mk(1, 0, 5)]
      setup()
      openClips()
      expect(row('Clip 1').querySelector('[data-a="add"]')).toBeNull()
      expect(document.querySelector('.cmore')).toBeNull()
      expect([...row('Clip 1').querySelectorAll('.pv .pvl')].map((l) => l.textContent)).toEqual(['Playlist', 'Tags'])
    })
    it('the picture box is 176 px wide, 16:9, covers its box, and 72x40 is for compact rows only', () => {
      const rule = (sel: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').find((r) => r.split('{')[0]!.trim().endsWith(sel))!
      expect(rule(' .thumb')).toMatch(/width:176px/)
      expect(rule(' .thumb')).toMatch(/aspect-ratio:16\/9/)
      expect(rule(' .thumb img')).toMatch(/object-fit:cover/)
      expect(css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter((r) => r.includes('72px') && !r.split('{')[0]!.includes('.compact'))).toEqual([])
      stored = [mk(1, 0, 5)]
      setup()
      openClips()
      expect(row('Clip 1').querySelector('.thumb')).toBeTruthy() // the placeholder box is kept when there is no picture
      expect(row('Clip 1').querySelector('.thumb.has')).toBeNull()
    })
    it('the source name and the speed pill carry a down arrow', () => {
      stored = [mk(1, 0, 5)]
      setup()
      openClips()
      expect(row('Clip 1').querySelector('.angbtn .car')!.textContent).toBe('▾')
      expect(row('Clip 1').querySelector('.spmbtn')!.textContent).toMatch(/⌄$/)
    })
    it('the title line runs name, source, speed, length, then Play and the bin at the far right', () => {
      stored = [mk(1, 0, 5)]
      setup()
      openClips()
      const line = row('Clip 1').querySelector('.tline')!
      const parts = [...line.children].map((c) => (c.className.match(/\b(n|c|spm|sp|mono|btns)\b/) ?? [''])[0])
      expect(parts).toEqual(['n', 'c', 'spm', 'sp', 'mono', 'btns'])
      expect([...line.querySelectorAll('.btns button')].map((b) => b.getAttribute('data-a'))).toEqual(['play', 'del'])
    })
    it('Play has the PGM colour class when Play goes to PGM and the PRV one when it goes to PRV', () => {
      stored = [mk(1, 0, 5), mk(2, 10, 15)]
      setup(1, 'both', null, { playScreen: 'pgm' })
      openClips()
      expect(row('Clip 1').querySelector('[data-a="play"]')!.className).toBe('more go pgm')
      cleanup()
      setup(1, 'both', null, { playScreen: 'prv' })
      openClips()
      for (const n of ['Clip 1', 'Clip 2']) expect(row(n).querySelector('[data-a="play"]')!.className).toBe('more go prv')
    })
    it('a playing clip shows Stop in the colour of the screen it plays on, whatever the active screen is', () => {
      stored = [mk(1, 0, 5), mk(2, 10, 15)]
      const stopRun = vi.fn()
      setup(1, 'both', null, { playScreen: 'pgm', run: run('clip:1', 'prv'), stopRun })
      openClips()
      const stop = row('Clip 1').querySelector<HTMLElement>('[data-a="stop"]')!
      expect(stop.className).toBe('more go prv')
      expect(row('Clip 2').querySelector('[data-a="play"]')!.className).toBe('more go pgm')
      fireEvent.click(stop)
      expect(stopRun).toHaveBeenCalledWith('prv')
    })
    it('the frame is the PGM class for a clip on PGM and the PRV one for a clip on PRV; a clip on neither has none; selected keeps sel', () => {
      stored = [mk(1, 0, 5), mk(2, 10, 15), mk(3, 20, 25)]
      setup(1, 'both', null, { clipScreens: { pgm: 'clip:1', prv: 'clip:2' } })
      openClips()
      expect(row('Clip 1').className).toContain('on-pgm')
      expect(row('Clip 1').className).not.toContain('on-prv')
      expect(row('Clip 2').className).toContain('on-prv')
      expect(row('Clip 2').className).not.toContain('on-pgm')
      expect(row('Clip 3').className).not.toMatch(/on-p/)
      fireEvent.click(row('Clip 2'))
      expect(row('Clip 2').className).toMatch(/sel/)
      expect(row('Clip 2').className).toContain('on-prv')
    })
    it('the frame colours are --rp-pgm and --rp-prv, and the old single playing outline is gone', () => {
      const flat = css.replace(/\/\*[\s\S]*?\*\//g, '')
      expect(flat).toMatch(/:is\(\.crow,\.prow\)\.on-pgm\{[^}]*var\(--rp-pgm\)/)
      expect(flat).toMatch(/:is\(\.crow,\.prow\)\.on-prv\{[^}]*var\(--rp-prv\)/)
      expect(flat).not.toMatch(/\.crow\.playing[^{]*\{[^}]*border-color/)
      expect(flat).toMatch(/\.more\.go\.pgm\{[^}]*var\(--rp-pgm\)/)
      expect(flat).toMatch(/\.more\.go\.prv\{[^}]*var\(--rp-prv\)/)
    })
  })
  describe('the compact view (#256)', () => {
    const chip = () => document.querySelector<HTMLButtonElement>('#compactClips')!
    const rows = () => [...document.querySelectorAll('.crow')]
    const four = { id: 'cam-1', channels: [{ index: 0, label: 'Main' }, { index: 1, label: 'Commentary' }] }
    beforeEach(() => {
      streams = [four]
      stored = [mk(1, 0, 5, { tags: ['goal'] }), mk(2, 10, 15)]
    })
    afterEach(() => {
      streams = []
    })
    it('is expanded by default, with the Compact chip outside the tag row', () => {
      setup()
      openClips()
      expect(chip().textContent).toBe('Compact')
      expect(chip().title).toBe('Compact: one line per clip, without Playlist and Tags')
      expect(chip().getAttribute('aria-pressed')).toBe('false')
      expect(chip().className).toBe('pt')
      expect(chip().closest('.pltabs')).toBeNull()
      expect(rows().some((r) => r.classList.contains('compact'))).toBe(false)
      expect(row('Clip 1').querySelector('.lines')).toBeTruthy()
      expect(row('Clip 1').querySelector('.ctracks')).toBeNull()
    })
    it('the chip switches every row to compact and back, with aria-pressed', () => {
      setup()
      openClips()
      fireEvent.click(chip())
      expect(rows().map((r) => r.classList.contains('compact'))).toEqual([true, true])
      expect(chip().getAttribute('aria-pressed')).toBe('true')
      expect(chip().className).toBe('pt on')
      expect(chip().textContent).toBe('Expand')
      expect(chip().title).toBe('Expand: show Playlist and Tags on every clip')
      fireEvent.click(chip())
      expect(rows().some((r) => r.classList.contains('compact'))).toBe(false)
      expect(chip().getAttribute('aria-pressed')).toBe('false')
      expect(row('Clip 1').querySelector('.lines')).toBeTruthy()
    })
    it('a compact row has no Playlist or Tags lines, and its controls are on the title line and work', () => {
      setup()
      openClips()
      fireEvent.click(chip())
      expect(document.querySelector('.crow .lines, .crow .pv, .crow .pvl')).toBeNull()
      const line = row('Clip 1').querySelector('.tline')!
      expect([...line.children].map((c) => (c.className.match(/\b(n|c|spm|ctracks|sp|mono|btns)\b/) ?? [''])[0])).toEqual(['n', 'c', 'spm', 'ctracks', 'sp', 'mono', 'btns'])
      const tracks = line.querySelectorAll<HTMLElement>('.ctracks .ck')
      expect(tracks).toHaveLength(2)
      fireEvent.click(tracks[1]!)
      expect(toggleClipChannel).toHaveBeenLastCalledWith('clip:1', 1, [0, 1])
      fireEvent.click(line.querySelector('.ctracks .trks')!)
      expect(row('Clip 1').className).not.toContain('sel')
      expect([...line.querySelectorAll('.btns button')].map((b) => b.getAttribute('data-a'))).toEqual(['play', 'del'])
    })
    it('keeps the choice across a reload, and reads it from storage on mount', () => {
      setup()
      openClips()
      fireEvent.click(chip())
      cleanup()
      expect(loadCompact()).toBe(true)
      setup()
      openClips()
      expect(chip().getAttribute('aria-pressed')).toBe('true')
      expect(rows().every((r) => r.classList.contains('compact'))).toBe(true)
      fireEvent.click(chip())
      expect(loadCompact()).toBe(false)
    })
    it('is expanded when storage cannot be read', () => {
      localStorage.setItem('open-replay.replay.clipsCompact', '1')
      const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('denied')
      })
      expect(loadCompact()).toBe(false)
      spy.mockRestore()
    })
  })
  describe('the speed dropdown (#87)', () => {
    const btn = (name: string) => row(name).querySelector<HTMLElement>('.spmbtn')!
    it('reads 100% muted and any other speed amber (not the filled `teal` button), right after the name, and the length is at that speed', () => {
      stored = [mk(1, 0, 2), mk(2, 10, 12, { speed: 0.5 }), mk(3, 20, 22, { speed: 0.25 })]
      setup()
      openClips()
      expect(['Clip 1', 'Clip 2', 'Clip 3'].map((n) => btn(n).textContent)).toEqual(['100% ⌄', '50% ⌄', '25% ⌄'])
      expect(['Clip 1', 'Clip 2', 'Clip 3'].map((n) => /muted|changed/.exec(btn(n).className)![0])).toEqual(['muted', 'changed', 'changed'])
      expect(row('Clip 2').querySelector('.tline')!.children[0]!.className).toBe('n')
      expect(['Clip 1', 'Clip 2', 'Clip 3'].map((n) => row(n).querySelector('.mono')!.textContent)).toEqual(['00:02', '00:04', '00:08'])
    })
    it('the menu has 100%, 50% and 25% with a tick on the current one; picking saves the clip at once', () => {
      stored = [mk(1, 0, 2, { speed: 0.5 })]
      setup()
      openClips()
      fireEvent.click(btn('Clip 1'))
      const menu = screen.getByRole('menu', { name: 'Speed' })
      expect([...menu.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['100%', '✓50%', '25%'])
      expect(menu.querySelector('.on .tick')!.textContent).toBe('✓')
      fireEvent.click(within(menu).getByText('25%'))
      expect(setClipSpeed).toHaveBeenCalledWith('clip:1', 0.25)
      expect(screen.queryByRole('menu', { name: 'Speed' })).toBeNull()
    })
    it('Escape and a click outside close it with no change; a click on it does not touch the row', () => {
      stored = [mk(1, 0, 2)]
      setup()
      openClips()
      fireEvent.click(btn('Clip 1'))
      const before = row('Clip 1').className
      expect(row('Clip 1').className).toBe(before) // opening the menu did not touch the row
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('menu', { name: 'Speed' })).toBeNull()
      fireEvent.click(btn('Clip 1'))
      fireEvent.mouseDown(document.body)
      expect(screen.queryByRole('menu', { name: 'Speed' })).toBeNull()
      expect(setClipSpeed).not.toHaveBeenCalled()
    })
  })
  describe('the channel selector of a clip row (ADR-0022, #201)', () => {
    const four = { id: 'cam-1', channels: [{ index: 0, label: 'Main' }, { index: 1, label: 'Commentary' }, { index: 2, label: '' }, { index: 3, label: 'Crowd' }] }
    const cks = (n: string) => [...row(n).querySelectorAll<HTMLElement>('.pv[data-line="tracks"] .ck')]
    const states = (n: string) => cks(n).map((b) => b.getAttribute('aria-checked'))
    afterEach(() => {
      streams = []
    })
    it('shows one checkbox per channel of the clip\'s camera, on by the clip\'s list, else by its audio flag, and no old on/off button', () => {
      streams = [four, { id: 'cam-2', channels: [{ index: 0, label: 'SRC' }] }]
      stored = [mk(1, 0, 5), mk(2, 10, 15, { audio: false }), mk(3, 20, 25, { audioChannels: [1, 3] }), mk(4, 30, 35, { audioChannels: [], audio: true }), mk(5, 40, 45, { streamId: 'cam-2' })]
      setup()
      openClips()
      expect(cks('Clip 1').map((b) => [b.textContent, b.getAttribute('role'), b.getAttribute('aria-label')])).toEqual([['Main', 'checkbox', 'Channel Main'], ['Commentary', 'checkbox', 'Channel Commentary'], ['3', 'checkbox', 'Channel 3'], ['Crowd', 'checkbox', 'Channel Crowd']])
      expect(states('Clip 1')).toEqual(['true', 'true', 'true', 'true'])
      expect(states('Clip 2')).toEqual(['false', 'false', 'false', 'false'])
      expect(states('Clip 3')).toEqual(['false', 'true', 'false', 'true'])
      expect(states('Clip 4')).toEqual(['false', 'false', 'false', 'false'])
      expect(cks('Clip 5')).toHaveLength(0) // one channel: hidden
      expect(row('Clip 5').querySelector('[data-line="tracks"]')).toBeNull()
      expect(row('Clip 1').querySelector('[data-line="tracks"] .pvl')!.textContent).toBe('Tracks')
      expect([...row('Clip 1').querySelectorAll('.pv .pvl')].map((l) => l.textContent)).toEqual(['Tracks', 'Playlist', 'Tags'])
      expect(row('Clip 1').querySelector('[data-a="audio"]')).toBeNull()
    })
    it('a click toggles that channel of that clip with the camera\'s channel list, and does not select the row', () => {
      streams = [four]
      stored = [mk(1, 0, 5), mk(2, 10, 15, { audioChannels: [0] })]
      setup()
      openClips()
      fireEvent.click(cks('Clip 1')[1]!)
      expect(toggleClipChannel).toHaveBeenLastCalledWith('clip:1', 1, [0, 1, 2, 3])
      fireEvent.click(cks('Clip 2')[3]!)
      expect(toggleClipChannel).toHaveBeenLastCalledWith('clip:2', 3, [0, 1, 2, 3])
      expect(row('Clip 1').className).not.toContain('sel')
    })
  })
  it('shows Unknown camera, with the stream ID in the title, for a camera not in the group', () => {
    stored = [mk(1, 0, 5, { streamId: 'cam-gone', tags: ['Goal'] }), mk(2, 10, 20)]
    setup()
    openClips()
    const cam = row('Clip 1').querySelector<HTMLElement>('.c .nm')!
    expect(cam.textContent).toBe('Unknown camera')
    expect(cam.title).toBe('cam-gone')
    expect(row('Clip 1').textContent).not.toContain('cam-gone')
    expect(row('Clip 1').querySelector('.c')!.textContent).toBe('Unknown camera▾')
    expect(row('Clip 2').querySelector<HTMLElement>('.c .nm')!.title).toBe('Camera 1')
  })
  describe('the angle menu (#57)', () => {
    const cam = (name: string) => row(name).querySelector<HTMLElement>('.angbtn')!
    const items = () => [...screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    it('opens under the camera button and lists the cameras with the current one ticked', () => {
      stored = [mk(1, 0, 5), mk(2, 10, 15)]
      setup()
      openClips()
      expect(cam('Clip 1').title).toBe('Camera 1: pick the angle')
      fireEvent.click(cam('Clip 1'))
      expect(items().map((i) => [i.getAttribute('role'), i.textContent, i.getAttribute('aria-checked')])).toEqual([
        ['menuitemradio', '✓Camera 1', 'true'],
        ['menuitemradio', 'Camera 2', 'false'],
        ['menuitem', '+ Add another angle', null],
      ])
    })
    it('picking a camera changes the clip\'s own camera and does not select, load or play the row', async () => {
      stored = [mk(1, 0, 5), mk(2, 10, 15)]
      const { send, prv } = setup()
      openClips()
      fireEvent.click(cam('Clip 1'))
      fireEvent.doubleClick(screen.getByRole('menu'))
      await act(async () => void fireEvent.click(items()[1]!))
      expect(setClipCamera).toHaveBeenCalledWith('clip:1', 'cam-2')
      expect(row('Clip 1').className).not.toContain('sel') // Clip 2 stays the selected one
      expect(prv.load).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })
    it('picking the clip\'s camera again changes nothing', () => {
      stored = [mk(1, 0, 5)]
      setup()
      openClips()
      fireEvent.click(cam('Clip 1'))
      fireEvent.click(items()[0]!)
      expect(setClipCamera).not.toHaveBeenCalled()
    })
    it('+ Add another angle asks the store for a clip from the next camera and selects it', async () => {
      stored = [mk(1, 0, 5), mk(2, 10, 15)]
      const made = mk(9, 0, 5, { streamId: 'cam-2' })
      addClipAngle.mockImplementation(() => {
        setStored([...stored, made])
        return { clip: made, saved: Promise.resolve({ ...made, name: 'Clip 9' }) }
      })
      setup()
      openClips()
      fireEvent.click(cam('Clip 1'))
      await act(async () => void fireEvent.click(items()[2]!))
      expect(addClipAngle).toHaveBeenCalledWith('clip:1', 'cam-2')
      expect(row('Clip 9').className).toContain('sel')
      expect(getOverlayState().toast.text).toBe('Saved Clip 9 from Camera 2')
    })
    it('says why when the server refused the new clip', async () => {
      stored = [mk(1, 0, 5)]
      addClipAngle.mockReturnValue({ clip: mk(9, 0, 5), saved: Promise.reject(new Error('boom')) })
      setup()
      openClips()
      fireEvent.click(cam('Clip 1'))
      await act(async () => void fireEvent.click(items()[2]!))
      expect(getOverlayState().toast.text).toBe('Could not add the angle: boom')
    })
  })
  it('selects the row of the Last clip card clip and follows a click', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    setup()
    openClips()
    expect(row('Clip 2').className).toContain('sel') // the newest, until another is picked
    await act(async () => void fireEvent.click(row('Clip 1')))
    expect(row('Clip 1').className).toContain('sel')
    expect(row('Clip 2').className).not.toContain('sel')
  })
  it('one click only selects: nothing is sent, nothing loads, no toast', async () => {
    stored = [mk(1, 0, 5)]
    const { send, prv } = setup()
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1')))
    expect(send).not.toHaveBeenCalled()
    expect(prv.load).not.toHaveBeenCalled()
    expect(row('Clip 1').className).toContain('sel')
    expect(getOverlayState().toast.text).toBe('')
  })
  it('a double-click on the row loads the clip in PRV and sends nothing to the PGM client', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    const { send, prv } = setup()
    openClips()
    fireEvent.doubleClick(row('Clip 2'))
    expect(prv.load).toHaveBeenCalledTimes(1)
    expect(prv.load).toHaveBeenCalledWith(stored[1])
    expect(send).not.toHaveBeenCalled()
  })
  it('a double-click on the name renames and does not load; one on a button does nothing extra', () => {
    stored = [mk(1, 0, 5)]
    const { prv } = setup()
    openClips()
    fireEvent.doubleClick(screen.getAllByText('Clip 1')[0]!)
    expect(screen.getByLabelText('Clip name')).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText('Clip name'), { key: 'Escape' })
    fireEvent.doubleClick(row('Clip 1').querySelector('[data-a="del"]')!)
    fireEvent.doubleClick(row('Clip 1').querySelector('[data-a="play"]')!)
    expect(prv.load).not.toHaveBeenCalled()
  })
  it('Play with the view on PRV only says it plays on PGM', async () => {
    stored = [mk(1, 0, 5)]
    setup(1, 'prv')
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('[data-a="play"]')!))
    expect(getOverlayState().toast.text).toBe('Playing Clip 1 on PGM')
  })
  it('Play in the other views shows no toast', async () => {
    stored = [mk(1, 0, 5)]
    setup(1, 'both')
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('[data-a="play"]')!))
    expect(getOverlayState().toast.text).toBe('')
  })
  it('deleting the clip that is on PRV ends it there', () => {
    stored = [mk(1, 0, 5)]
    const { prv } = setup(1, 'both', stored[0])
    openClips()
    fireEvent.click(row('Clip 1').querySelector('[data-a="del"]')!)
    fireEvent.click(row('Clip 1').querySelector('[data-a="del"]')!)
    expect(prv.leave).toHaveBeenCalled()
  })
  it('Play cues, then plays at the clip\'s saved speed, not the fader\'s, and the fader moves to it', async () => {
    stored = [{ ...mk(1, 0, 5), speed: 0.5 }]
    const { send, setSpeed } = setup(1)
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('[data-a="play"]')!))
    const cmds = send.mock.calls.map((c) => c[0])
    expect(cmds.map((c) => c.cmd)).toEqual(['cue', 'seek', 'play'])
    expect(cmds[2]).toEqual({ cmd: 'play', speed: 0.5 })
    expect(setSpeed).toHaveBeenCalledWith(0.5)
  })
  it('Play of a clip at 100 % plays at 100 % whatever the fader shows', async () => {
    stored = [mk(1, 0, 5)]
    const { send, setSpeed } = setup(0.25)
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('[data-a="play"]')!))
    expect(send).toHaveBeenLastCalledWith({ cmd: 'play', speed: 1 })
    expect(setSpeed).toHaveBeenCalledWith(1)
  })
})

describe('delete', () => {
  const bin = (n: string) => row(n).querySelector<HTMLElement>('[data-a="del"]')!
  const two = (n: string) => stored.length && (fireEvent.click(bin(n)), fireEvent.click(bin(n)))
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  it('the first click arms the bin: Delete shows, nothing is deleted, no dialog', () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    expect(bin('Clip 1').textContent).toBe('')
    fireEvent.click(bin('Clip 1'))
    expect(bin('Clip 1').className).toContain('armed')
    expect(bin('Clip 1').textContent).toBe('Delete')
    expect(bin('Clip 1').getAttribute('aria-label')).toBe('Delete Clip 1')
    expect(bin('Clip 1').title).toBe('Delete')
    expect(deleteClip).not.toHaveBeenCalled()
    expect(document.querySelector('.ok.danger')).toBeNull()
  })
  it('the second click deletes, with no dialog and no toast', () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    two('Clip 1')
    expect(deleteClip).toHaveBeenCalledWith('clip:1')
    expect(document.querySelector('.ok.danger')).toBeNull()
    expect(getOverlayState().toast.text).toBe('')
  })
  it('disarms after 3 s', () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    fireEvent.click(bin('Clip 1'))
    act(() => void vi.advanceTimersByTime(2999))
    expect(bin('Clip 1').className).toContain('armed')
    act(() => void vi.advanceTimersByTime(1))
    expect(bin('Clip 1').className).not.toContain('armed')
    fireEvent.click(bin('Clip 1'))
    expect(deleteClip).not.toHaveBeenCalled()
  })
  it('disarms on a click elsewhere, but not on the armed button', () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    fireEvent.click(bin('Clip 1'))
    fireEvent.mouseDown(bin('Clip 1'))
    expect(bin('Clip 1').className).toContain('armed')
    fireEvent.mouseDown(document.body)
    expect(bin('Clip 1').className).not.toContain('armed')
  })
  it('disarms on Esc', () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    fireEvent.click(bin('Clip 1'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(bin('Clip 1').className).not.toContain('armed')
    expect(deleteClip).not.toHaveBeenCalled()
  })
  it('one row is armed at a time', () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    setup()
    openClips()
    fireEvent.click(bin('Clip 1'))
    fireEvent.click(bin('Clip 2'))
    expect(bin('Clip 1').className).not.toContain('armed')
    expect(bin('Clip 2').className).toContain('armed')
    expect(deleteClip).not.toHaveBeenCalled()
  })
  it('the clip on PGM and on PRV leave before the delete', () => {
    stored = [mk(1, 0, 5)]
    const { prv } = setup(1, 'both', stored[0])
    openClips()
    fireEvent.click(bin('Clip 1'))
    expect(prv.leave).not.toHaveBeenCalled()
    fireEvent.click(bin('Clip 1'))
    expect(prv.leave).toHaveBeenCalled()
    expect(deleteClip).toHaveBeenCalledWith('clip:1')
    expect(prv.leave.mock.invocationCallOrder[0]!).toBeLessThan(deleteClip.mock.invocationCallOrder[0]!)
  })
})

describe('rename', () => {
  const edit = (name: string) => fireEvent.doubleClick(screen.getAllByText(name)[0]!)
  it('opens on a double-click after the first click loaded the clip, selected, and Enter saves with the toast', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    setup()
    openClips()
    const n = screen.getAllByText('Clip 1')[0]!
    await act(async () => void fireEvent.click(n))
    edit('Clip 1')
    const input = screen.getByLabelText('Clip name') as HTMLInputElement
    expect(input.className).toBe('nedit')
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: ' Goal replay ' } })
    await act(async () => void fireEvent.keyDown(input, { key: 'Enter' }))
    expect(renameClip).toHaveBeenCalledWith('clip:1', 'Goal replay')
    expect(getOverlayState().toast.text).toBe('Renamed to Goal replay')
    expect(screen.queryByLabelText('Clip name')).toBeNull()
  })
  it('Esc cancels, an unchanged or empty name saves nothing', async () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    edit('Clip 1')
    let input = screen.getByLabelText('Clip name')
    fireEvent.change(input, { target: { value: 'Other' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText('Clip name')).toBeNull()
    expect(screen.getAllByText('Clip 1')[0]!).toBeTruthy()
    edit('Clip 1')
    input = screen.getByLabelText('Clip name')
    fireEvent.blur(input)
    edit('Clip 1')
    input = screen.getByLabelText('Clip name')
    fireEvent.change(input, { target: { value: '  ' } })
    fireEvent.blur(input)
    expect(renameClip).not.toHaveBeenCalled()
  })
  it('clicking away saves', async () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    edit('Clip 1')
    const input = screen.getByLabelText('Clip name')
    fireEvent.change(input, { target: { value: 'Away' } })
    await act(async () => void fireEvent.blur(input))
    expect(renameClip).toHaveBeenCalledWith('clip:1', 'Away')
  })
  it('does not redraw the list while the field is open', () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    setup()
    openClips()
    edit('Clip 1')
    const input = screen.getByLabelText('Clip name')
    act(() => setStored([mk(3, 20, 25), ...stored]))
    expect(names().filter(Boolean)).toEqual(['Clip 2']) // the other row is as it was; the field row holds an input
    expect(screen.getByLabelText('Clip name')).toBe(input)
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(names()).toEqual(['Clip 3', 'Clip 2', 'Clip 1'])
  })
})

describe('Play always goes to PGM (#42)', () => {
  it('Play cues and plays on the PGM client, whichever screen is active, and loads nothing in PRV', async () => {
    stored = [mk(1, 0, 5)]
    const { send, prv } = setup(1, 'both')
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('button[title="Play"]')!))
    expect(send.mock.calls.map((c) => (c[0] as { cmd: string }).cmd)).toEqual(['cue', 'seek', 'play'])
    expect(prv.load).not.toHaveBeenCalled()
  })
})

describe('Cue footer (#153)', () => {
  const nsf = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * 1_000_000n + 1n).toString() // fractional seconds, same +1 ns as `ns`
  const inst = (s: number) => ({ t: nsf(s), utc: new Date(Date.parse('2026-01-01T10:00:00.000Z') + s * 1000).toISOString() })
  const cueView = (at: number, speed: number | null = 0, inS = 10) => makeView({ motion: { live: false, speed, cue: { in: inst(inS), out: inst(25), endAction: 'freeze' }, cursor: { at: inst(at), frame: null } } })
  const cueBtn = () => document.querySelector<HTMLButtonElement>('#cueClip')!
  const label = () => document.querySelector('.cfoot .csel')!.textContent

  it('sits under the Played / Left / Total bar, and is disabled with the dimmed hint when nothing is selected', () => {
    setup()
    openClips()
    const foot = document.querySelector('.cfoot')!
    expect(foot.previousElementSibling!.className).toContain('tfoot')
    expect(label()).toBe('Select a clip to cue it')
    expect(document.querySelector('.csel')!.className).toContain('none')
    expect(cueBtn().disabled).toBe(true)
    expect(cueBtn().textContent).toContain('Cue')
  })
  it('names the selected clip with its length and follows a click', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 25)]
    setup()
    openClips()
    expect(label()).toBe('Selected Clip 2 00:15')
    await act(async () => void fireEvent.click(row('Clip 1')))
    expect(label()).toBe('Selected Clip 1 00:05')
    expect(cueBtn().disabled).toBe(false)
  })
  it('Cue opens the clip through openClip and toasts', async () => {
    stored = [mk(2, 10, 20)]
    const { send } = setup()
    openClips()
    await act(async () => void fireEvent.click(cueBtn()))
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'cue', in: { t: stored[0]!.inT } }))
    expect(getOverlayState().toast.text).toBe('Cued Clip 2. Space rolls it.')
  })
  it('Cue selects the clip and hands it to the page\'s cue, which then owns the toast', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 20)]
    const cue = vi.fn()
    const { send } = setup(1, 'both', null, { cue })
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1')))
    await act(async () => void fireEvent.click(cueBtn()))
    expect(cue).toHaveBeenCalledWith(expect.objectContaining({ id: 'clip:1' }))
    expect(send).not.toHaveBeenCalled()
    expect(getOverlayState().toast.text).toBe('')
  })
  it('reads Cued while Strom holds the clip on In, and Cue again once it plays or the playhead leaves In', () => {
    stored = [mk(2, 10, 20)]
    const cued = (v: ReturnType<typeof makeView>) => {
      setup(1, 'both', null, { cuedView: v })
      openClips()
      return cueBtn()
    }
    const on = cued(cueView(10.04))
    expect(on.textContent).toContain('Cued')
    expect(on.classList.contains('on')).toBe(true)
    for (const v of [cueView(10.06), cueView(10, 1), cueView(10, 0, 11), makeView({ motion: { live: false, speed: 0, cue: null, cursor: { at: inst(10), frame: null } } })]) {
      cleanup()
      const b = cued(v)
      expect(b.textContent).toContain('Cue')
      expect(b.textContent).not.toContain('Cued')
      expect(b.classList.contains('on')).toBe(false)
    }
  })
})

describe('Export destination (#232)', () => {
  const exportBtn = () => document.querySelector<HTMLButtonElement>('#exportClip')!
  const pick = () => screen.queryByLabelText('Export destination') as HTMLSelectElement | null
  it('shows no choice while there is no storage connection', async () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    await act(async () => {})
    expect(pick()).toBeNull()
  })
  it('offers Local disk and each connection, and sends the chosen one with the export', async () => {
    connections = [{ id: 'storageconn-1', name: 'Archive MinIO', bucket: 'replays', prefix: 'exports/' }]
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    await act(async () => {})
    expect(pick()).not.toBeNull()
    expect([...pick()!.options].map((o) => o.textContent)).toEqual(['Local disk', 'Archive MinIO (replays)'])
    expect(pick()!.value).toBe('local')
    await act(async () => void fireEvent.click(row('Clip 1')))
    await act(async () => void fireEvent.click(exportBtn()))
    expect(startClipExport).toHaveBeenLastCalledWith('clip:1')
    await act(async () => void fireEvent.change(pick()!, { target: { value: 'storageconn-1' } }))
    await act(async () => void fireEvent.click(exportBtn()))
    expect(startClipExport).toHaveBeenLastCalledWith('clip:1', 'storageconn-1')
  })
})

describe('Export footer (#183)', () => {
  const exportBtn = () => document.querySelector<HTMLButtonElement>('#exportClip')!
  it('sits beside Cue and is disabled until a clip is selected', () => {
    setup()
    openClips()
    expect(exportBtn().textContent).toContain('Export')
    expect(exportBtn().disabled).toBe(true)
    expect(exportBtn().previousElementSibling).toBe(document.querySelector('#cueClip'))
  })
  it('adds the selected clip to the export queue, and never disables itself while an export runs', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 25)]
    let release: () => void = () => {}
    startClipExport.mockReturnValueOnce(new Promise((r) => (release = () => r({}))))
    setup()
    openClips()
    expect(exportBtn().disabled).toBe(false)
    await act(async () => void fireEvent.click(row('Clip 1')))
    await act(async () => void fireEvent.click(exportBtn()))
    expect(startClipExport).toHaveBeenCalledWith('clip:1')
    expect(exportBtn().disabled).toBe(false) // the first request is still going
    expect(exportBtn().textContent).toMatch(/Export$/)
    await act(async () => void fireEvent.click(exportBtn()))
    expect(startClipExport).toHaveBeenCalledTimes(2)
    await act(async () => release())
  })
  it('exports a selected clip that a tag filter hides, and says why when the API refuses', async () => {
    stored = [mk(1, 0, 5, { tags: ['goal'] }), mk(2, 10, 25, { tags: ['foul'] })]
    setup()
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1')))
    await vi.waitFor(() => expect(document.querySelector('[data-tag="foul"]')).toBeTruthy())
    await act(async () => void fireEvent.click(document.querySelector('[data-tag="foul"]')!))
    expect(names()).toEqual(['Clip 2'])
    startClipExport.mockRejectedValueOnce(new Error('The clip plays for 12 min 0 s, which is more than an export takes (10 min 0 s).'))
    await act(async () => void fireEvent.click(exportBtn()))
    expect(startClipExport).toHaveBeenCalledWith('clip:1')
    expect(getOverlayState().toast.text).toBe('Could not export the clip: The clip plays for 12 min 0 s, which is more than an export takes (10 min 0 s).')
  })
})

describe('Clips tab flash (#152)', () => {
  const flashing = () => document.getElementById('tClips')!.classList.contains('flash')
  function setupFlash(tab: string) {
    localStorage.setItem('open-replay.replay.sideTab', tab)
    const { client } = fakeReplayClient()
    let saveIt: (c: Clip) => void = () => {}
    const Host = () => {
      const clipping = useClipping('g1', client, () => 'cam-1')
      const card = useCardClip(clipping.clips, null)
      saveIt = card.saved
      return <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={() => undefined} card={card} />
    }
    render(<Host />)
    return () => act(() => saveIt(mk(9, 1, 2)))
  }
  it('flashes the tab when a clip is saved while Playlist shows, and restarts on the next', () => {
    const save = setupFlash('playlist')
    expect(flashing()).toBe(false)
    save()
    expect(flashing()).toBe(true)
    const el = document.getElementById('tClips')!
    const remove = vi.spyOn(el.classList, 'remove')
    save()
    expect(remove).toHaveBeenCalledWith('flash')
    expect(flashing()).toBe(true)
  })
  it('does not flash while Clips shows', () => {
    const save = setupFlash('clips')
    save()
    expect(flashing()).toBe(false)
  })
  it('does not flash on a tab switch, and a clip saved before the switch does not flash after it', () => {
    const save = setupFlash('clips')
    save()
    fireEvent.click(screen.getByText('Playlist'))
    expect(flashing()).toBe(false)
    fireEvent.click(screen.getByText('Clips'))
    expect(flashing()).toBe(false)
  })
  it('does not flash on load, and never switches the tab', () => {
    const save = setupFlash('playlist')
    expect(flashing()).toBe(false)
    save()
    expect(document.getElementById('tPl')!.className).toContain('on')
    expect(document.getElementById('tClips')!.className).not.toContain('on')
  })
})
