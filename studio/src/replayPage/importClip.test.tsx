// Import in the Clips tab (#239): pick a connection and a key, the job shows in the queue with its progress, then the clip appears marked
// Imported; a failed job shows its message and adds no clip; a file from this computer is offered too (see localImport.test.tsx). The API is a small fake.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'

let stored: Clip[] = []
const listeners = new Set<() => void>()
let connections: { id: string; name: string; bucket: string; prefix: string }[] = []
let job: Record<string, unknown> | null = null
const calls: string[] = []
const loadLibrary = vi.fn(async () => {})
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { renameClip: vi.fn(), deleteClip: vi.fn(), updateClip: vi.fn(), saveClip: vi.fn(), setClipCamera: vi.fn(), setClipSpeed: vi.fn(), toggleClipChannel: vi.fn(), addClipAngle: vi.fn(), settled: async () => {} },
    loadLibrary: () => loadLibrary(),
    useData: () => ({
      clips: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
      marks: [],
      playlists: [],
      library: { status: 'loading' },
      settings: { markTags: [] },
      store: { streams: [] },
    }),
  }
})
vi.mock('../lib/libraryApi', () => ({
  libraryApi: {
    listTags: async () => [],
    listExports: async () => [],
    storageConnections: async () => connections,
    storageObjects: async (id: string) => (calls.push(`objects ${id}`), { prefix: '', objects: [{ key: 'in/match.mp4', size: 5_000_000 }, { key: 'in/other.mp4', size: 1000 }] }),
    startImport: async (g: string, c: string, k: string) => {
      calls.push(`start ${g} ${c} ${k}`)
      job = { jobId: 'j1', groupId: g, connectionId: c, connectionName: 'Archive', key: k, fileName: k.split('/').pop(), state: 'downloading', progress: 0.25 }
      return structuredClone(job)
    },
    listImports: async () => (job ? [structuredClone(job)] : []),
    cancelImport: async () => job,
    removeImport: async () => (calls.push('remove'), (job = null)),
  },
}))
vi.mock('../lib/replayApi', () => ({ setPreview: vi.fn(), take: vi.fn(), playlistRun: vi.fn(async () => ({ running: false })) }))

import { resetDestinations } from './exportDestination'
import { SidePanel } from './ClipsTab'
import { ImportQueue } from './ImportQueue'
import { importPoll, resetImports } from './mediaImport'
import { OverlayHost } from './overlays'
import { fakeReplayClient } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'

const setStored = (c: Clip[]) => {
  stored = c
  listeners.forEach((l) => l())
}
const imported: Clip = { id: 'clip:9', groupId: 'g1', number: 9, name: 'match.mp4', streamId: 'imp-1', inT: '1000000000', outT: '5000000000', at: 0, durationMs: 4000, tags: [], imported: true }
const camera: Clip = { id: 'clip:1', groupId: 'g1', number: 1, name: 'Goal', streamId: 'cam-1', inT: '1000000000', outT: '3000000000', at: 0, durationMs: 2000, tags: [] }

function setup() {
  const { client } = fakeReplayClient()
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <>
        <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={() => 'Camera 1'} cameras={[{ streamId: 'cam-1', label: 'Camera 1' }]} card={card} prv={{ load: vi.fn(async () => {}), open: null, leave: vi.fn() }} mode="both" />
        <ImportQueue groupId="g1" />
        <OverlayHost />
      </>
    )
  }
  render(<Host />)
}
const pick = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
  fireEvent.click(screen.getByText('List files'))
  fireEvent.click(await screen.findByText(/in\/match\.mp4/))
  fireEvent.click(screen.getByText('Import file'))
}

beforeEach(() => {
  stored = [camera]
  connections = [{ id: 'c1', name: 'Archive', bucket: 'b', prefix: '' }]
  job = null
  calls.length = 0
  loadLibrary.mockClear()
  importPoll.ms = 10
  resetDestinations()
  resetImports()
})
afterEach(cleanup)

describe('import in the Clips tab', () => {
  it('imports a picked file, shows its progress, then the clip marked Imported', async () => {
    setup()
    await pick()
    await waitFor(() => expect(calls).toContain('start g1 c1 in/match.mp4'))
    const q = await screen.findByRole('region', { name: 'Imports' })
    expect(within(q).getByText('match.mp4')).toBeTruthy()
    expect(within(q).getByText('25%')).toBeTruthy()
    expect(within(q).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25')
    expect(document.querySelectorAll('.imptag')).toHaveLength(0)
    loadLibrary.mockImplementationOnce(async () => setStored([camera, imported]))
    job = { ...job!, state: 'finished', progress: 1, clipId: 'clip:9' }
    await waitFor(() => expect(loadLibrary).toHaveBeenCalled())
    await waitFor(() => expect(document.querySelectorAll('.imptag')).toHaveLength(1))
    expect(document.querySelector('.crow[data-clip="clip:9"] .imptag')!.textContent).toBe('Imported')
    expect(document.querySelector('.crow[data-clip="clip:1"] .imptag')).toBeNull()
    // the finished row is cleared from the list; the clip stays
    fireEvent.click(await screen.findByRole('button', { name: 'Remove import match.mp4' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Imports' })).toBeNull())
    expect(document.querySelector('[data-clip="clip:9"]')).toBeTruthy()
  })

  it('takes a typed key', async () => {
    setup()
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
    fireEvent.change(screen.getByLabelText('Object key'), { target: { value: 'x/typed.mp4' } })
    fireEvent.click(screen.getByText('Import file'))
    await waitFor(() => expect(calls).toContain('start g1 c1 x/typed.mp4'))
  })

  it('shows a failed job with its message and adds no clip', async () => {
    setup()
    await pick()
    await screen.findByRole('region', { name: 'Imports' })
    job = { ...job!, state: 'failed', error: 'Strom cannot read the file.' }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40))
    })
    expect((await screen.findByRole('alert')).textContent).toBe('Strom cannot read the file.')
    expect(loadLibrary).not.toHaveBeenCalled()
    expect(document.querySelectorAll('.crow')).toHaveLength(1)
    expect(document.querySelectorAll('.imptag')).toHaveLength(0)
  })

  it('offers this computer next to the storage connections, and only that without a connection', async () => {
    setup()
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
    const sel = screen.getByLabelText('Import connection') as HTMLSelectElement
    expect([...sel.options].map((o) => o.textContent)).toEqual(['Archive (b)'])
    expect(screen.getByLabelText('Storage connection')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('This computer'))
    expect(screen.getByLabelText('Local file')).toBeTruthy()
    cleanup()
    connections = []
    resetDestinations()
    setup()
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
    expect(screen.getByLabelText('Local file')).toBeTruthy()
    expect((screen.getByLabelText('Storage connection') as HTMLInputElement).disabled).toBe(true)
  })
})
