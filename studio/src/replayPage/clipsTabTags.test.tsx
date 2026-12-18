// The Clips tab, part B (#9): the tag filter row, the More tags box, "+" New tag, the tag menus, and the Playlist, Tracks and Tags lines of a clip row (#51, #211).
// Runs the real store, the real tag store and the real library client against a small in-memory fake of the API
// (`../lib/api`), so what is asserted on the wire is what the page would send.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Doc = Record<string, unknown> & { id: string; tags?: string[] }
const srv = vi.hoisted(() => ({
  clips: [] as Doc[],
  playlists: [] as Doc[],
  /** Tags made with "+" (no clip yet); the list also holds every tag on a clip. */
  made: [] as string[],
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
  const tagList = () => {
    const names = new Set<string>([...srv.made, ...srv.clips.flatMap((c) => c.tags ?? [])])
    return [...names].sort().map((name) => ({ name, count: srv.clips.filter((c) => (c.tags ?? []).includes(name)).length }))
  }
  const api = async (path: string, init?: { method?: string; json?: unknown }) => {
    const method = init?.method ?? 'GET'
    const json = init?.json as Record<string, unknown> | undefined
    if (method !== 'GET') srv.calls.push({ method, path, json })
    const tag = /^\/groups\/g1\/tags\/(.+)$/.exec(path)
    if (path === '/groups/g1/tags') {
      if (method === 'GET') return tagList()
      const name = json!.name as string
      if (tagList().some((t) => t.name === name)) throw new ApiError('exists', 409)
      srv.made.push(name)
      return { name, count: 0 }
    }
    if (tag) {
      const from = decodeURIComponent(tag[1]!)
      if (method === 'PATCH') {
        const to = json!.name as string
        srv.made = srv.made.map((n) => (n === from ? to : n))
        for (const c of srv.clips) if (c.tags?.includes(from)) c.tags = [...new Set(c.tags.map((t) => (t === from ? to : t)))]
        return { name: to, count: 0 }
      }
      srv.made = srv.made.filter((n) => n !== from)
      for (const c of srv.clips) c.tags = (c.tags ?? []).filter((t) => t !== from)
      return null
    }
    if (path.startsWith('/clips?groupId=')) return srv.clips.map((c) => ({ id: c.id, tags: c.tags ?? [] }))
    if (path.startsWith('/clips?')) return srv.clips
    if (path.startsWith('/playlists?')) return srv.playlists
    if (path.startsWith('/marks?')) return []
    const clip = /^\/clips\/(.+)$/.exec(path)
    if (clip) {
      const id = decodeURIComponent(clip[1]!)
      if (method === 'DELETE') {
        srv.clips = srv.clips.filter((c) => c.id !== id)
        return null
      }
      Object.assign(srv.clips.find((c) => c.id === id)!, json)
      return srv.clips.find((c) => c.id === id)
    }
    if (path === '/playlists' && method === 'POST') {
      srv.playlists.push({ ...(json as Doc) })
      return json
    }
    const pl = /^\/playlists\/(.+)$/.exec(path)
    if (pl) {
      const id = decodeURIComponent(pl[1]!)
      if (method === 'PATCH') Object.assign(srv.playlists.find((p) => p.id === id)!, json)
      return srv.playlists.find((p) => p.id === id) ?? null
    }
    throw new Error(`unexpected ${method} ${path}`)
  }
  return { api, ApiError, API_URL: 'http://api.test' }
})
vi.mock('../lib/replayApi', () => ({ setPreview: vi.fn(), take: vi.fn(), playlistRun: vi.fn(async () => ({ running: false })) }))

import { OverlayHost } from './overlays'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { SidePanel } from './ClipsTab'
import type { CardRowHooks } from './CardRows'
import { createTagStore, type TagStore } from './chipMenus'
import { fitChips } from './fitChips'
import { filterClips, liveFilter, orderTags } from './clipsTabLogic'
import { fakeReplayClient } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import { usePageKeys } from './pageKeys'

const T0 = 1_000_000_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(s) * 1_000_000_000n).toString()
const clipDoc = (n: number, tags: string[] = []): Doc => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(n * 10), outT: ns(n * 10 + 5), utcMs: 0, tags, rev: 'r' })
const plDoc = (id: string, name: string, clips: string[] = [], groupId = 'g1'): Doc => ({ id, name, groupId, items: clips.map((clipId) => ({ clipId, speed: 1 })), autoPlay: false, endAction: 'freeze' })

const hooks = { onPlaylistLeave: vi.fn(), onPlaylistJoin: vi.fn() } satisfies CardRowHooks
let store: TagStore

/** Stands in for the viewer, which mounts before the side panel and leaves the open clip on Esc. */
const Leave = ({ on }: { on: () => void }) => (usePageKeys({ escape: on }), null)

function setup(leave?: () => void) {
  const { client } = fakeReplayClient()
  store = createTagStore('g1')
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <>
        {leave && <Leave on={leave} />}
        <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={() => 'Camera 1'} card={card} tagStore={store} hooks={hooks} />
        <OverlayHost />
      </>
    )
  }
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  return render(<Host />)
}

const chips = () =>
  [...document.querySelectorAll<HTMLElement>('.pltabs .pt:not(.add):not(.more)')]
    .filter((b) => b.style.display !== 'none')
    .map((b) => `${b.querySelector('span')!.textContent} ${b.querySelector('b')!.textContent}`)
const chip = (name: string) => document.querySelector<HTMLElement>(`.pltabs .pt[data-tag="${name}"]`)!
const rowNames = () => [...document.querySelectorAll('.crow .n')].map((n) => n.textContent)
const moreChip = () => document.querySelector<HTMLElement>('.pltabs .pt.more')!
const calls = (method: string) => srv.calls.filter((c) => c.method === method)
const press = (key: string) => fireEvent.keyDown(document.body, { key })

beforeEach(() => {
  srv.clips = [clipDoc(1, ['Goal', 'Save']), clipDoc(2, ['Goal']), clipDoc(3)]
  srv.playlists = [plDoc('p1', 'Highlights'), plDoc('p2', 'Replays', ['clip:3']), plDoc('px', 'Other group', [], 'g2')]
  srv.made = ['Foul', 'Offside', 'Zed']
  srv.calls = []
  hooks.onPlaylistLeave.mockClear()
  hooks.onPlaylistJoin.mockClear()
  localStorage.clear()
  resetOverlays()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
  delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
})

describe('logic', () => {
  it('orders tags most used first, then A to Z, without touching the input', () => {
    const list = [{ name: 'Foul', count: 0 }, { name: 'Goal', count: 2 }, { name: 'Save', count: 1 }, { name: 'Offside', count: 1 }, { name: 'Dive', count: 0 }]
    expect(orderTags(list).map((t) => t.name)).toEqual(['Goal', 'Offside', 'Save', 'Dive', 'Foul'])
    expect(list[0]!.name).toBe('Foul')
  })
  it('filters clips by tag and drops a tag that is gone', () => {
    const cs = [{ tags: ['a'] }, { tags: [] }] as never[]
    expect(filterClips(cs, null)).toHaveLength(2)
    expect(filterClips(cs, 'a')).toHaveLength(1)
    expect(liveFilter('a', ['a', 'b'])).toBe('a')
    expect(liveFilter('x', ['a'])).toBeNull()
    expect(liveFilter(null, ['a'])).toBeNull()
  })
})

describe('filter row', () => {
  it('lists All plus every tag with counts, most used first then A to Z', async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chips()).toEqual(['All 3', 'Goal 2', 'Save 1', 'Foul 0', 'Offside 0', 'Zed 0']))
    expect(document.querySelector('.pltabs .pt.add')!.getAttribute('title')).toBe('New tag')
    expect(document.querySelector('.pltabs .pt.on')!.textContent).toContain('All')
  })
  it('click a tag to filter, All to clear, and "No clips match." when nothing is left', async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
    fireEvent.click(chip('Goal'))
    expect(rowNames()).toEqual(['Clip 2', 'Clip 1'])
    expect(chip('Goal').className).toContain('on')
    fireEvent.click(chip('Zed'))
    expect(rowNames()).toEqual([])
    expect(screen.getByText('No clips match.')).toBeTruthy()
    fireEvent.click(screen.getByText('All'))
    expect(rowNames()).toEqual(['Clip 3', 'Clip 2', 'Clip 1'])
    expect(screen.queryByText('No clips match.')).toBeNull()
  })
  it('a selected clip hidden by the tag filter still shows in the footer and can be cued (#153)', async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
    fireEvent.click(chip('Goal')) // Clip 3 (the newest, selected) is not Goal
    expect(rowNames()).toEqual(['Clip 2', 'Clip 1'])
    expect(document.querySelector('.cfoot .csel')!.textContent).toBe('Selected Clip 3 00:05')
    const cue = document.querySelector<HTMLButtonElement>('#cueClip')!
    expect(cue.disabled).toBe(false)
    await act(async () => void fireEvent.click(cue))
    expect(getOverlayState().toast.text).toBe('Cued Clip 3. Space rolls it.')
  })
  it('says "No clips yet." with no clips, even with tags', async () => {
    srv.clips = []
    setup()
    await vi.waitFor(() => expect(chip('Zed')).toBeTruthy())
    expect(screen.getByText('No clips yet.')).toBeTruthy()
    fireEvent.click(chip('Zed'))
    expect(screen.queryByText('No clips match.')).toBeNull()
  })
  it('keeps the filter across a switch to the Playlist tab and back', async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
    fireEvent.click(chip('Goal'))
    fireEvent.click(document.querySelector('#tPl')!)
    fireEvent.click(document.querySelector('#tClips')!)
    expect(chip('Goal').className).toContain('on')
    expect(rowNames()).toEqual(['Clip 2', 'Clip 1'])
  })
})

describe('fit to two rows', () => {
  // Every child of the row is 10 px tall; the box holds `cap` of them. jsdom lays nothing out, so the sizes are stubbed.
  let cap = 100
  let resize: () => void = () => {}
  let observed: Element | null = null
  const stubSizes = () => {
    const visible = (el: HTMLElement) => [...el.children].filter((c) => (c as HTMLElement).style.display !== 'none').length
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('pltabs') ? visible(this) * 10 : 0 } })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('pltabs') ? cap * 10 : 0 } })
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resize = cb } observe(el: Element) { observed = el } disconnect() {} })
  }
  const many = () => {
    srv.made = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']
    srv.clips = [clipDoc(1, ['T6']), clipDoc(2)]
  }
  beforeEach(() => {
    cap = 100
    stubSizes()
    many()
  })

  it('hides nothing while the chips fit, and shows no More chip', async () => {
    setup()
    await vi.waitFor(() => expect(chips()).toHaveLength(7))
    expect(moreChip().style.display).toBe('none')
  })
  it('hides chips from the end behind "+ More (n)", keeping All, and "+" stays', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(moreChip().textContent).toBe('+ More (4)'))
    expect(chips()).toEqual(['All 2', 'T6 1', 'T1 0'])
    expect(moreChip().style.display).toBe('')
    expect(document.querySelector('.pltabs .pt.add')).toBeTruthy()
  })
  it('never hides the active chip', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(chip('T3')).toBeTruthy())
    fireEvent.click(chip('T3'))
    expect(chips()).toContain('T3 0')
    expect(chips()).toContain('All 2')
    expect(moreChip().textContent).toBe('+ More (4)')
  })
  it('re-fits when the panel changes size, watching the tab body', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(moreChip().textContent).toBe('+ More (4)'))
    expect((observed as HTMLElement).id).toBe('sideBody')
    cap = 100
    act(() => resize())
    expect(chips()).toHaveLength(7)
    expect(moreChip().style.display).toBe('none')
    cap = 7
    act(() => resize())
    expect(moreChip().textContent).toBe('+ More (2)')
  })
  it('fitChips alone: no More chip means nothing to do', () => {
    const row = document.createElement('div')
    expect(fitChips(row)).toBe(0)
  })
  it('the More tags box lists every tag with its count, filters on a click and closes', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(moreChip().textContent).toBe('+ More (4)'))
    fireEvent.click(moreChip())
    const box = screen.getByRole('dialog')
    expect(within(box).getByText('Tags')).toBeTruthy()
    expect(within(box).getByText('Show only the clips with this tag.')).toBeTruthy()
    expect([...box.querySelectorAll('.rp-tag')].map((t) => t.textContent)).toEqual(['T6 1', 'T1 0', 'T2 0', 'T3 0', 'T4 0', 'T5 0'])
    fireEvent.click(within(box).getByText('T4 0'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(chip('T4').className).toContain('on')
    expect(rowNames()).toEqual([])
  })
  it('the More tags box closes with Close, Esc and a click outside', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(moreChip().textContent).toBe('+ More (4)'))
    fireEvent.click(moreChip())
    fireEvent.click(screen.getByText('Close'))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(moreChip())
    press('Escape')
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(moreChip())
    fireEvent.click(screen.getByRole('dialog').parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('+ New tag', () => {
  const open = async () => {
    setup()
    await vi.waitFor(() => expect(chip('Zed')).toBeTruthy())
    fireEvent.click(document.querySelector('.pltabs .pt.add')!)
    return screen.getByRole('dialog')
  }
  it('opens the dialog with the exact texts', async () => {
    const d = await open()
    expect(within(d).getByText('New tag')).toBeTruthy()
    expect(within(d).getByText('It shows up here and on the Last clip card, ready to tap.')).toBeTruthy()
    expect((within(d).getByLabelText('New tag') as HTMLInputElement).value).toBe('')
    expect([...d.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel', 'Add'])
  })
  it('Add with an empty field does nothing and keeps focus in it', async () => {
    const d = await open()
    fireEvent.click(within(d).getByText('Add'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(document.activeElement).toBe(within(d).getByLabelText('New tag'))
    expect(calls('POST')).toHaveLength(0)
  })
  it('Enter adds the tag with count 0 and shows the toast', async () => {
    const d = await open()
    const input = within(d).getByLabelText('New tag')
    fireEvent.change(input, { target: { value: ' Dive ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(chips()).toContain('Dive 0'))
    expect(calls('POST')).toEqual([{ method: 'POST', path: '/groups/g1/tags', json: { name: 'Dive' } }])
    expect(getOverlayState().toast.text).toBe('Tag "Dive" added')
    expect(store.tags().map((t) => t.name)).toContain('Dive') // the Last clip card reads the same list
  })
  it('Cancel adds nothing', async () => {
    const d = await open()
    fireEvent.click(within(d).getByText('Cancel'))
    expect(calls('POST')).toHaveLength(0)
  })
})

describe('tag menus', () => {
  const ready = async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
  }
  it('right-click on a tag chip offers Rename tag and Delete tag; All has no menu', async () => {
    await ready()
    fireEvent.contextMenu(screen.getByText('All'))
    expect(getOverlayState().menu).toBeNull()
    fireEvent.contextMenu(chip('Zed'))
    expect(getOverlayState().menu!.items.map((i) => (i === '-' ? '-' : i.label))).toEqual(['Rename tag "Zed"', '-', 'Delete tag'])
  })
  it('rename: dialog, toast, and the filter follows the new name', async () => {
    await ready()
    fireEvent.click(chip('Goal'))
    fireEvent.contextMenu(chip('Goal'))
    fireEvent.click(screen.getByText('Rename tag "Goal"'))
    const d = screen.getByRole('dialog')
    expect(within(d).getByText('Rename the tag')).toBeTruthy()
    const input = within(d).getByLabelText('Rename the tag') as HTMLInputElement
    expect(input.value).toBe('Goal')
    expect([...d.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel', 'Save'])
    fireEvent.change(input, { target: { value: 'Goals' } })
    fireEvent.click(within(d).getByText('Save'))
    expect(getOverlayState().toast.text).toBe('Tag renamed to Goals')
    await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/groups/g1/tags/Goal', json: { name: 'Goals' } }]))
    await vi.waitFor(() => expect(chips()).toContain('Goals 2'))
    expect(chip('Goals').className).toContain('on')
    await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 2', 'Clip 1'])) // the clips were read again with the new tag
    expect(document.querySelector('.pltabs .pt.on')!.textContent).toContain('Goals')
  })
  it('renaming a tag that is not active leaves the filter alone', async () => {
    await ready()
    fireEvent.click(chip('Save'))
    fireEvent.contextMenu(chip('Goal'))
    fireEvent.click(screen.getByText('Rename tag "Goal"'))
    fireEvent.change(screen.getByDisplayValue('Goal'), { target: { value: 'Goals' } })
    fireEvent.click(screen.getByText('Save', { selector: 'button.ok' }))
    expect(chip('Save').className).toContain('on')
  })
  it.each([
    ['Goal', 'It comes off 2 clips. The clips stay.'],
    ['Save', 'It comes off 1 clip. The clips stay.'],
    ['Zed', 'No clip has it.'],
  ])('delete %s: dialog text, toast, tag leaves the row', async (tag, text) => {
    await ready()
    fireEvent.contextMenu(chip(tag))
    fireEvent.click(screen.getByText('Delete tag'))
    const d = screen.getByRole('dialog')
    expect(within(d).getByText(`Delete the tag "${tag}"?`)).toBeTruthy()
    expect(within(d).getByText(text)).toBeTruthy()
    expect(within(d).getByText('Delete').className).toContain('danger')
    fireEvent.click(within(d).getByText('Delete'))
    expect(getOverlayState().toast.text).toBe(`Tag "${tag}" deleted`)
    await vi.waitFor(() => expect(calls('DELETE')).toEqual([{ method: 'DELETE', path: `/groups/g1/tags/${tag}`, json: undefined }]))
    await vi.waitFor(() => expect(chip(tag)).toBeNull())
  })
  it('deleting the active tag falls back to All with every clip listed', async () => {
    await ready()
    fireEvent.click(chip('Goal'))
    expect(rowNames()).toHaveLength(2)
    fireEvent.contextMenu(chip('Goal'))
    fireEvent.click(screen.getByText('Delete tag'))
    fireEvent.click(screen.getByText('Delete', { selector: 'button.ok' }))
    await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 3', 'Clip 2', 'Clip 1']))
    expect(document.querySelector('.pltabs .pt.on')!.textContent).toContain('All')
  })
})

describe('the lines under a clip row (#211)', () => {
  const rowOf = (name: string) => screen.getAllByText(name)[0]!.closest('.crow') as HTMLElement
  const ready = async (leave?: () => void) => {
    setup(leave)
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
  }
  const open = async (name = 'Clip 1') => {
    await ready()
    return rowOf(name)
  }
  const pv = (box: HTMLElement, label: string) => [...box.querySelectorAll('.pv')].find((r) => r.querySelector('.pvl')!.textContent === label) as HTMLElement
  const texts = (el: HTMLElement) => [...el.querySelectorAll('.pchip')].map((c) => c.textContent)

  describe('always shown', () => {
    it('every row has its Playlist and Tags lines without opening anything, and there is no + button, panel or Open all', async () => {
      await ready()
      for (const n of ['Clip 1', 'Clip 2', 'Clip 3']) {
        const r = rowOf(n)
        expect([...r.querySelectorAll('.pv .pvl')].map((l) => l.textContent)).toEqual(['Playlist', 'Tags'])
        expect(r.querySelector('[data-a="add"]')).toBeNull()
        expect(r.className).not.toContain('open')
      }
      expect(document.querySelector('.cmore')).toBeNull()
      expect(document.querySelector('.tagbar .fold')).toBeNull()
    })
    it('the Tags row of the tag filter stays as it was: its chips and the + chip', async () => {
      await ready()
      expect(document.querySelector('.tagbar > .pltabs')).toBeTruthy()
      expect(document.querySelector('.pltabs .pt.add')).toBeTruthy()
    })
    it('clicking a chip does not select the row, and a double-click on one does nothing to the row', async () => {
      await ready()
      const sel = () => document.querySelector('.crow.sel')?.getAttribute('data-clip') ?? null
      const before = sel()
      const r = rowOf('Clip 2')
      fireEvent.click(within(pv(r, 'Tags')).getByText('Zed'))
      fireEvent.doubleClick(within(pv(r, 'Tags')).getByText('Zed'))
      fireEvent.click(r.querySelector('.pvl')!)
      expect(sel()).toBe(before)
      expect(before).not.toBe('clip:2')
    })
  })

  describe('content', () => {
    it('Playlist row first then Tags; every known tag, this clip\'s on', async () => {
      const box = await open()
      expect(texts(pv(box, 'Playlist'))).toEqual(['Highlights', 'Replays', '+ Playlist']) // the other group's list is not here
      expect(texts(pv(box, 'Tags'))).toEqual(['Goal', 'Save', 'Foul', 'Offside', 'Zed', '+ Tag'])
      expect([...pv(box, 'Tags').querySelectorAll('.pchip.on')].map((c) => c.textContent)).toEqual(['Goal', 'Save'])
    })
    it('a playlist tap applies at once: the clip goes in with no speed of its own, and #10 hears of it', async () => {
      const box = await open()
      fireEvent.click(within(pv(box, 'Playlist')).getByText('Highlights'))
      await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/playlists/p1', json: { items: [{ clipId: 'clip:1', enabled: true }] } }]))
      await vi.waitFor(() => expect(within(pv(box, 'Playlist')).getByText('✓ Highlights')).toBeTruthy())
      expect(hooks.onPlaylistJoin).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }))
    })
    it('a second tap takes the clip out and tells #10 to stop that playlist', async () => {
      srv.playlists[0]!.items = [{ clipId: 'clip:1', speed: 1 }]
      const box = await open()
      fireEvent.click(within(pv(box, 'Playlist')).getByText('✓ Highlights'))
      await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/playlists/p1', json: { items: [] } }]))
      await vi.waitFor(() => expect(hooks.onPlaylistLeave).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' })))
      expect(hooks.onPlaylistJoin).not.toHaveBeenCalled()
    })
    it('a tag tap puts the tag on or off at once', async () => {
      const box = await open()
      fireEvent.click(within(pv(box, 'Tags')).getByText('Foul'))
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
      expect(calls('PATCH')[0]).toEqual({ method: 'PATCH', path: '/clips/clip%3A1', json: { tags: ['Goal', 'Save', 'Foul'] } })
      await vi.waitFor(() => expect(within(pv(rowOf('Clip 1'), 'Tags')).getByText('Foul').className).toContain('on'))
      fireEvent.click(within(pv(rowOf('Clip 1'), 'Tags')).getByText('Goal'))
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
      expect(calls('PATCH')[1]!.json).toEqual({ tags: ['Save', 'Foul'] })
      await vi.waitFor(() => expect(chips()).toContain('Foul 1')) // the counts follow
    })
    it('"+ Playlist" makes a new playlist in this group with Auto-play on and puts the clip in it', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Playlist'))
      const input = within(box).getByPlaceholderText('New playlist name')
      expect(document.activeElement).toBe(input)
      fireEvent.change(input, { target: { value: 'Best of' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
      const [post] = calls('POST')
      expect(post!.path).toBe('/playlists')
      expect(post!.json).toMatchObject({ name: 'Best of', groupId: 'g1', autoPlay: true, items: [] })
      const created = (post!.json as { id: string }).id
      expect(calls('PATCH')[0]).toEqual({ method: 'PATCH', path: `/playlists/${encodeURIComponent(created)}`, json: { items: [{ clipId: 'clip:1', enabled: true }] } })
      expect(getOverlayState().toast.text).toBe('Clip 1 → Best of')
    })
    it('"+ Playlist" matches an existing name without regard to case: no new playlist', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Playlist'))
      const input = within(box).getByPlaceholderText('New playlist name')
      fireEvent.change(input, { target: { value: 'rEpLaYs' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
      expect(calls('POST')).toHaveLength(0)
      expect(calls('PATCH')[0]).toEqual({ method: 'PATCH', path: '/playlists/p2', json: { items: [{ clipId: 'clip:3', speed: 1 }, { clipId: 'clip:1', enabled: true }] } })
    })
    it('"+ Playlist" does not match a playlist of another group', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Playlist'))
      const input = within(box).getByPlaceholderText('New playlist name')
      fireEvent.change(input, { target: { value: 'other group' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(calls('POST')).toHaveLength(1))
      expect(calls('POST')[0]!.json).toMatchObject({ name: 'other group', groupId: 'g1' })
    })
    it('"+ Tag" makes the tag and puts it on the clip', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Tag'))
      const input = within(box).getByPlaceholderText('New or existing tag')
      fireEvent.change(input, { target: { value: 'Dive' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
      expect(calls('POST')).toEqual([{ method: 'POST', path: '/groups/g1/tags', json: { name: 'Dive' } }])
      expect(calls('PATCH')[0]!.json).toEqual({ tags: ['Goal', 'Save', 'Dive'] })
    })
    it('right-click on a tag chip in the row offers the tag menu', async () => {
      const box = await open()
      fireEvent.contextMenu(within(pv(box, 'Tags')).getByText('Zed'))
      expect(getOverlayState().menu!.items.map((i) => (i === '-' ? '-' : i.label))).toEqual(['Rename tag "Zed"', '-', 'Delete tag'])
    })
    it('a clip deleted by the bin leaves with its lines', async () => {
      await ready()
      const bin = rowOf('Clip 3').querySelector<HTMLElement>('[data-a="del"]')!
      fireEvent.click(bin)
      fireEvent.click(bin)
      await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 2', 'Clip 1']))
    })
  })

  describe('Esc', () => {
    it('with no armed bin, Esc is left to the viewer', async () => {
      const leave = vi.fn()
      await ready(leave)
      press('Escape')
      expect(leave).toHaveBeenCalledTimes(1)
    })
    it('Esc disarms an armed bin and does not leave the open clip', async () => {
      const leave = vi.fn()
      await ready(leave)
      const bin = rowOf('Clip 1').querySelector<HTMLElement>('[data-a="del"]')!
      fireEvent.click(bin)
      expect(bin.className).toContain('armed')
      press('Escape')
      expect(bin.className).not.toContain('armed')
      expect(leave).not.toHaveBeenCalled()
      press('Escape')
      expect(leave).toHaveBeenCalledTimes(1)
    })
    it('Esc in the add field closes only the field', async () => {
      const leave = vi.fn()
      await ready(leave)
      const box = rowOf('Clip 1')
      fireEvent.click(within(box).getByText('+ Tag'))
      const input = within(box).getByPlaceholderText('New or existing tag')
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(within(box).queryByPlaceholderText('New or existing tag')).toBeNull()
      expect(within(box).getByText('+ Tag')).toBeTruthy()
      expect(leave).not.toHaveBeenCalled()
    })
    it('Esc in the "+ Playlist" field closes only the field', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Playlist'))
      const input = within(box).getByPlaceholderText('New playlist name')
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(within(box).queryByPlaceholderText('New playlist name')).toBeNull()
    })
  })

  // Layout and pixel values are not checked here (studio/CLAUDE.md): the stylesheet carries them; this pins the rules the markup relies on.
  describe('the stylesheet', () => {
    const css = readFileSync(resolve(__dirname, 'clipsTab.css'), 'utf8')
    it('has the label column and chip sizes for the lines, and none of the + panel or Open all rules', () => {
      expect(css).toMatch(/\.crow \.pv>\.pvl\{flex:0 0 52px;font-size:11px/)
      expect(css).toMatch(/\.crow \.pchip\{font-size:12px;padding:2px 10px/)
      expect(css).not.toMatch(/\.cmore|\.fold|cmore-open|cmore-shut/)
    })
  })
})
