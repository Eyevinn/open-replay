import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/whep', () => ({ connectWhep: vi.fn(), WHEP_CONNECT_DELAY_MS: 0 }))
import { TAB_HIDDEN_CLOSE_MS } from '../lib/tabHidden'
import { setVisibility } from '../lib/testVisibility'
import { connectWhep } from '../lib/whep'
import { fakeReplayClient, makeView } from './testView'
import { Viewer } from './Viewer'
import { saveSound } from './viewerPrefs'

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

let closed: string[]

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
  closed = []
  vi.mocked(connectWhep).mockReset()
  vi.mocked(connectWhep).mockImplementation(async (url) => () => {
    closed.push(url)
  })
})
afterEach(() => {
  cleanup()
  setVisibility('visible')
  vi.useRealTimers()
})

async function hideViewer(sound: boolean, active: 'pgm' | 'prv') {
  saveSound(sound)
  const { client } = fakeReplayClient()
  render(<Viewer client={client} view={makeView()} programUrl="pgm" previewUrl="prv" mode="both" active={active} angle={null} />)
  await advance(0)
  act(() => setVisibility('hidden'))
  await advance(TAB_HIDDEN_CLOSE_MS)
  return closed.sort()
}

describe('PGM and PRV in a hidden tab', () => {
  it.each([
    ['pgm', 'prv'],
    ['prv', 'pgm'],
  ] as const)('with Sound on, keeps only the heard screen (%s)', async (active, other) => {
    expect(await hideViewer(true, active)).toEqual([other])
  })

  it('with Sound off, closes both', async () => {
    expect(await hideViewer(false, 'pgm')).toEqual(['pgm', 'prv'])
  })
})
