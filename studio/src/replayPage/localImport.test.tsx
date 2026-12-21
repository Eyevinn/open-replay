// Import from this computer (#240): the file goes to the API in parts, an interrupted upload is continued, a refused file sends no part and the
// reason is shown. The API is a small fake that keeps what it was sent.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../lib/api'

const PART = 10
let have = 0 // parts the fake API holds
let refuse: ApiError | null = null
let failPart: { n: number; times: number; error: Error } | null = null
const calls: string[] = []
const sent: { n: number; size: number }[] = []
const job = { jobId: 'j1', groupId: 'g1', connectionId: 'local', connectionName: 'This computer', key: 'match.mp4', fileName: 'match.mp4', state: 'downloading', progress: 0 }

vi.mock('../lib/libraryApi', () => ({
  libraryApi: {
    storageConnections: async () => [],
    listImports: async () => [],
    createUpload: async (name: string, size: number, print: string) => {
      calls.push(`create ${name} ${size} ${print}`)
      if (refuse) throw refuse
      return { uploadId: 'u1', fileName: name, size, partBytes: PART, totalParts: Math.ceil(size / PART), parts: have, complete: false }
    },
    uploadPart: async (id: string, n: number, blob: Blob) => {
      if (failPart && failPart.n === n && failPart.times > 0) {
        failPart.times--
        throw failPart.error
      }
      calls.push(`part ${id} ${n}`)
      sent.push({ n, size: blob.size })
      have = n + 1
      return {}
    },
    startLocalImport: async (g: string, id: string) => (calls.push(`start ${g} ${id}`), { ...job }),
  },
}))

import { ImportButton } from './ImportPanel'
import { resetDestinations } from './exportDestination'
import { resetImports, startLocalImport, uploadRetry } from './mediaImport'
import { OverlayHost } from './overlays'

const fileOf = (n: number, name = 'match.mp4') => new File([new Uint8Array(n)], name, { type: 'video/mp4', lastModified: 1700000000000 })

beforeEach(() => {
  have = 0
  refuse = null
  failPart = null
  calls.length = 0
  sent.length = 0
  uploadRetry.delayMs = 1
  resetDestinations()
  resetImports()
})
afterEach(cleanup)

describe('startLocalImport', () => {
  it('sends the file in order in parts of the size the API names, then starts the import', async () => {
    const shares: number[] = []
    expect(await startLocalImport('g1', fileOf(25), (s) => shares.push(s))).toBeNull()
    expect(sent).toEqual([{ n: 0, size: 10 }, { n: 1, size: 10 }, { n: 2, size: 5 }])
    expect(calls[0]).toBe('create match.mp4 25 match.mp4|25|1700000000000')
    expect(calls.at(-1)).toBe('start g1 u1')
    expect(shares.at(-1)).toBe(1)
    expect(shares).toEqual([...shares].sort((a, b) => a - b))
  })

  it('continues an interrupted upload from the first part the API does not have', async () => {
    have = 2
    expect(await startLocalImport('g1', fileOf(25), () => {})).toBeNull()
    expect(sent).toEqual([{ n: 2, size: 5 }])
  })

  it('tries a part again after a network failure, and says the upload can be continued when it keeps failing', async () => {
    failPart = { n: 1, times: 2, error: new Error('network down') }
    expect(await startLocalImport('g1', fileOf(25), () => {})).toBeNull()
    expect(sent.map((p) => p.n)).toEqual([0, 1, 2])
    have = 0
    sent.length = 0
    calls.length = 0
    failPart = { n: 1, times: 9, error: new Error('network down') }
    const problem = await startLocalImport('g1', fileOf(25), () => {})
    expect(problem).toBe('network down Choose the same file again to continue the upload.')
    expect(sent.map((p) => p.n)).toEqual([0])
    expect(calls.some((c) => c.startsWith('start'))).toBe(false)
    // and the same file again goes on from part 1
    failPart = null
    expect(await startLocalImport('g1', fileOf(25), () => {})).toBeNull()
    expect(sent.map((p) => p.n)).toEqual([0, 1, 2])
  })

  it('does not try a part again that the API refused', async () => {
    failPart = { n: 0, times: 1, error: new ApiError('Part 0 is 9 bytes; it must be 10.', 422) }
    expect(await startLocalImport('g1', fileOf(25), () => {})).toBe('Part 0 is 9 bytes; it must be 10.')
    expect(sent).toEqual([])
  })
})

describe('the import panel, from this computer', () => {
  const open = async () => {
    render(
      <>
        <ImportButton groupId="g1" />
        <OverlayHost />
      </>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
    await screen.findByLabelText('Local file')
  }
  const choose = (f: File) => fireEvent.change(screen.getByLabelText('Local file'), { target: { files: [f] } })

  it('uploads the chosen file and closes when the import is taken', async () => {
    await open()
    expect((screen.getByText('Import file') as HTMLButtonElement).disabled).toBe(true)
    choose(fileOf(25))
    fireEvent.click(screen.getByText('Import file'))
    await waitFor(() => expect(calls).toContain('start g1 u1'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent).toHaveLength(3)
  })

  it('shows the limit in the message of a file that is too big, and sends no part', async () => {
    refuse = new ApiError('The file is 3.0 GiB, above the 2.0 GiB (2147483648 bytes) Strom accepts for a download. Use a smaller file.', 413)
    await open()
    choose(fileOf(25))
    fireEvent.click(screen.getByText('Import file'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('2147483648 bytes')
    expect(alert.textContent).toContain('Strom accepts for a download')
    expect(sent).toEqual([])
    expect(calls.some((c) => c.startsWith('start'))).toBe(false)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('shows the message of a file that does not fit on the disk, and one that needs PUBLIC_URL', async () => {
    refuse = new ApiError('Open Replay has not enough free disk space for this file: it needs 3.0 GiB, 1 MiB is free.', 507)
    await open()
    choose(fileOf(25))
    fireEvent.click(screen.getByText('Import file'))
    expect((await screen.findByRole('alert')).textContent).toContain('not enough free disk space')
    refuse = new ApiError('Import from local disk needs the environment variable PUBLIC_URL: Open Replay\'s own public address.', 503)
    fireEvent.click(screen.getByText('Import file'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('PUBLIC_URL'))
    expect(sent).toEqual([])
  })
})
