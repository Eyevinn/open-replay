import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

let stored: Clip[] = []
let nextNumber = 1
const listeners = new Set<() => void>()
const saveClipAction = vi.fn(async (c: Omit<Clip, 'id' | 'number' | 'name' | 'tags'>) => {
  const clip: Clip = { ...c, id: `clip:${nextNumber}`, number: nextNumber, name: `Clip ${nextNumber}`, tags: [] }
  nextNumber++
  stored = [...stored, clip]
  listeners.forEach((l) => l())
  return clip
})
const setClipTags = vi.fn(async (_id: string, _tags: string[]) => {})
const addItem = vi.fn(async (_pl: string, _clip: string) => {})
const createPlaylist = vi.fn((_name: string, _group: string, _o: { autoPlay?: boolean }) => 'pl:new')
const playlists = [{ id: 'pl:1', groupId: 'g1', name: 'Highlights', items: [] }]
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { saveClip: (c: Parameters<typeof saveClipAction>[0]) => saveClipAction(c), setClipTags: (a: string, b: string[]) => setClipTags(a, b), addItem: (a: string, b: string) => addItem(a, b), createPlaylist: (a: string, b: string, o: { autoPlay?: boolean }) => createPlaylist(a, b, o), updateClip: vi.fn(), renameClip: vi.fn() },
    useData: () => ({
      clips: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
      marks: [],
      playlists,
      settings: { markTags: ['Goal', 'Foul'] },
    }),
  }
})
const tagList = [
  { name: 'Goal', count: 2 },
  { name: 'Foul', count: 1 },
]
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => tagList), createTag: vi.fn(async () => {}) } }))
vi.mock('../lib/replayApi', () => ({ setPreview: vi.fn(), take: vi.fn(), playlistRun: vi.fn(async () => ({ running: false })) }))

import { createTagStore } from './chipMenus'
import { resetClipDraft, setClipMode, currentDraft, loadMode } from './clipDraft'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { QuickPanel } from './QuickPanel'
import { fakeReplayClient, makeView } from './testView'
import { Timeline } from './Timeline'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import { CLOSE_FLAGS_PCT, flagSides } from './timelineMath'

const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * 1_000_000n).toString()
const inst = (s: number) => ({ t: ns(s), utc: new Date(Date.parse('2026-01-01T10:00:00.000Z') + s * 1000).toISOString() })
const names: Record<string, string> = { 'cam-1': 'Camera 1', 'cam-2': 'Camera 2' }

function viewLive(): ReplayView {
  const v = makeView({ motion: { live: true, speed: 1 } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3600), liveEdgeEstimate: null, end: null } }
}

let selected = 'cam-1'
function setup() {
  const v = viewLive()
  const { client, send } = fakeReplayClient(v)
  const marks = [3000, 3010, 3020, 3030]
  send.mockImplementation(async (cmd: { cmd: string }) => ({ motion: null, clientRef: null, mark: cmd.cmd === 'mark' && marks.length ? { at: inst(marks.shift()!), frame: null } : null }))
  const tagStore = createTagStore('g1')
  const Host = () => {
    const clipping = useClipping('g1', client, () => selected)
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <>
        <Timeline client={client} view={v} clipping={clipping} />
        <button type="button" onClick={clipping.markIn}>
          mark-in
        </button>
        <button type="button" onClick={clipping.markOut}>
          mark-out
        </button>
        <QuickPanel client={client} view={v} speed={1} setSpeed={vi.fn()} groupId="g1" streamId={() => selected} cameraName={(id) => names[id]} card={card} clipping={clipping} tagStore={tagStore} />
      </>
    )
  }
  render(<Host />)
}

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }))
  await flush()
}
const markRange = async () => {
  await click('mark-in')
  await click('mark-out')
}

beforeEach(() => {
  stored = []
  nextNumber = 1
  selected = 'cam-1'
  localStorage.clear()
  resetOverlays()
  resetClipDraft()
  for (const f of [saveClipAction, setClipTags, addItem, createPlaylist]) f.mockClear()
})
afterEach(cleanup)

describe('Tag first (#65)', () => {
  it('is Tag after by default, kept per browser', () => {
    setup()
    expect(screen.getByRole('button', { name: 'Tag after' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Tag first' }))
    expect(localStorage.getItem('open-replay.replay.clipMode')).toBe('first')
    expect(loadMode()).toBe('first')
  })

  it('Tag after: Mark Out saves at once, no draft', async () => {
    setup()
    await markRange()
    expect(saveClipAction).toHaveBeenCalledTimes(1)
    expect(currentDraft()).toBeNull()
  })

  it('the empty card shows the hint and disables Discard and Add', async () => {
    setup()
    await act(async () => setClipMode('first'))
    expect(screen.getByText('NEW CLIP', { exact: false })).toBeTruthy()
    expect(screen.getByText('Mark In and Out, or press Clip')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '+ Add' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Mark Out makes a draft and saves nothing; In and Out stay set', async () => {
    setup()
    await act(async () => setClipMode('first'))
    await markRange()
    expect(saveClipAction).not.toHaveBeenCalled()
    expect(screen.getByText('Not saved yet')).toBeTruthy()
    expect(screen.getByText('00:10')).toBeTruthy()
    expect(document.querySelector('.io.in')).not.toBeNull()
    expect(document.querySelector('.io.out')).not.toBeNull()
  })

  it('Clip N s makes a draft, saves nothing and draws the range', async () => {
    setup()
    await act(async () => setClipMode('first'))
    await click(/Clip 10 s/)
    expect(saveClipAction).not.toHaveBeenCalled()
    expect(screen.getByText('Not saved yet')).toBeTruthy()
    expect(document.querySelector('.rng')).not.toBeNull()
    expect(document.querySelector('.io.out')).not.toBeNull()
  })

  it('the pill follows the selected camera', async () => {
    setup()
    await act(async () => setClipMode('first'))
    await markRange()
    expect(screen.getByText('Camera 1')).toBeTruthy()
  })

  it('Add saves one clip from the selected camera with the picked tags and playlists', async () => {
    setup()
    await act(async () => setClipMode('first'))
    await markRange()
    fireEvent.click(await screen.findByRole('button', { name: 'Goal' }))
    fireEvent.click(screen.getByRole('button', { name: 'Highlights' }))
    await click('+ Add')
    expect(saveClipAction).toHaveBeenCalledTimes(1)
    expect(saveClipAction.mock.calls[0]![0]).toMatchObject({ groupId: 'g1', streamId: 'cam-1', inT: ns(3000), outT: ns(3010) })
    expect(setClipTags).toHaveBeenCalledWith('clip:1', ['Goal'])
    expect(addItem).toHaveBeenCalledWith('pl:1', 'clip:1')
    expect(getOverlayState().toast.text).toBe('Added Clip 1 · Camera 1')
    expect(screen.getByText('✓ Camera 1')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add again' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
  })

  it('Add again from another camera saves a second clip, same In and Out', async () => {
    setup()
    await act(async () => setClipMode('first'))
    await markRange()
    await click('+ Add')
    selected = 'cam-2'
    fireEvent.click(screen.getByRole('button', { name: 'Tag first' })) // a re-render: the pill follows the camera
    await click(/Add/)
    expect(saveClipAction).toHaveBeenCalledTimes(2)
    expect(saveClipAction.mock.calls[1]![0]).toMatchObject({ streamId: 'cam-2', inT: ns(3000), outT: ns(3010) })
    expect(screen.getByText('✓ Camera 1, Camera 2')).toBeTruthy()
  })

  it('+ Tag and + Playlist create and pick for the draft', async () => {
    setup()
    await act(async () => setClipMode('first'))
    await markRange()
    await click('+ Playlist')
    const field = screen.getByLabelText('+ Playlist')
    fireEvent.change(field, { target: { value: 'Replays' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(createPlaylist).toHaveBeenCalledWith('Replays', 'g1', { autoPlay: true })
    expect(currentDraft()?.playlistIds).toEqual(['pl:new'])
    await click('+ Tag')
    const tf = screen.getByLabelText('+ Tag')
    fireEvent.change(tf, { target: { value: 'Penalty' } })
    fireEvent.keyDown(tf, { key: 'Enter' })
    await waitFor(() => expect(currentDraft()?.tags).toEqual(['Penalty']))
    expect(saveClipAction).not.toHaveBeenCalled()
  })

  it('Discard clears the draft and the In / Out; after an Add it reads Done and the clips stay', async () => {
    setup()
    await act(async () => setClipMode('first'))
    await markRange()
    await click('Discard')
    expect(currentDraft()).toBeNull()
    expect(document.querySelector('.io.in')).toBeNull()
    expect(saveClipAction).not.toHaveBeenCalled()

    nextNumber = 5
    await click('mark-in')
    await click('mark-out')
    await click('+ Add')
    await click('Done')
    expect(currentDraft()).toBeNull()
    expect(document.querySelector('.io.in')).toBeNull()
    expect(stored).toHaveLength(1)
  })
})

describe('flag placement', () => {
  it('flags are centred unless In and Out are less than 6 % apart', () => {
    expect(flagSides(10, 10 + CLOSE_FLAGS_PCT)).toEqual({ in: 'centre', out: 'centre' })
    expect(flagSides(10, 12)).toEqual({ in: 'left', out: 'right' })
    expect(flagSides(40, 40)).toEqual({ in: 'left', out: 'right' })
  })
})
