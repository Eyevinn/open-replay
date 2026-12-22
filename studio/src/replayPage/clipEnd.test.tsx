// "At clip end" on the Clips tab (#214): the replay's setting for a single clip, and a change reaching a clip that plays.
// Real store against a small fake of the API; nothing here needs a live service.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => {
  class ApiError extends Error {}
  const api = async (path: string) => (path.startsWith('/clips?') || path.startsWith('/playlists?') || path.startsWith('/streams') || path.endsWith('/tags') ? [] : {})
  return { api, ApiError, API_URL: 'http://api.test' }
})

import type { Clip } from '../model'
import type { ReplayView } from '../lib/replayV3/types'
import { actions } from '../state/store'
import { bindClipEnd, clipEndSeen } from './clipEndStore'
import { SidePanel } from './ClipsTab'
import { fakeReplayClient, makeView } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'

const NS = (s: number) => (1_000_000_000_000n + BigInt(Math.round(s * 1000)) * 1_000_000n).toString()
const inst = (s: number) => ({ t: NS(s), utc: null })
const clip = { id: 'clip:1', groupId: 'g1', number: 1, name: 'Kickflip', streamId: 'cam-1', inT: NS(10), outT: NS(14), at: 0, durationMs: 4000, tags: [] } as Clip
const viewOf = (motion: Partial<ReplayView['motion']>): ReplayView => ({ ...makeView({ motion }), grid: { outputFrameNs: 40_000_000, sourceFrameNs: null } })
const playing = (speed = 0.5) => viewOf({ cue: { in: inst(10), out: inst(15), endAction: 'freeze' }, speed, live: false, cursor: { at: inst(11), frame: null } })
const cued = () => viewOf({ cue: { in: inst(10), out: inst(15), endAction: 'freeze' }, speed: 0, live: false, cursor: { at: inst(10), frame: null } })

function setup(pgm?: { view: ReplayView; open: Clip | null }) {
  const { client, send } = fakeReplayClient()
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={() => 'Camera 1'} card={card} pgm={pgm} />
  }
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  render(<Host />)
  return { send }
}
const select = () => screen.getByLabelText('At clip end') as HTMLSelectElement
const kept = () => JSON.parse(localStorage.getItem('open-replay-studio.v2') ?? '{}').settings ?? {}

beforeEach(() => {
  localStorage.clear()
  actions.updateSettings({ framesAfter: undefined })
  bindClipEnd('g1')
})
afterEach(cleanup)

describe('At clip end on the Clips tab (#214)', () => {
  it('sits to the right of the tags row with the three actions, Hold last frame first', () => {
    setup()
    expect([...select().options].map((o) => o.textContent)).toEqual(['Hold last frame', 'Back to live', 'Loop'])
    expect(select().value).toBe('freeze')
    const bar = select().closest('.tagbar')!
    expect(bar.querySelector('.pltabs')!.compareDocumentPosition(select()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('changes the clip setting and sends nothing while the clip is only cued', () => {
    const { send } = setup({ view: cued(), open: clip })
    fireEvent.change(select(), { target: { value: 'loop' } })
    expect(kept().clipEndAction).toBeUndefined() // not kept in the browser
    expect(select().value).toBe('loop')
    expect(send).not.toHaveBeenCalled()
  })

  it('a clip that plays on PGM takes the change as a new play with its speed, Out plus Seconds after', () => {
    const { send } = setup({ view: playing(0.5), open: clip })
    fireEvent.change(select(), { target: { value: 'live' } })
    expect(send).toHaveBeenCalledWith({ cmd: 'play', speed: 0.5, until: { t: NS(15) }, end_action: 'live' })
  })

  it('sends nothing when PGM holds no clip', () => {
    const { send } = setup({ view: playing(), open: null })
    fireEvent.change(select(), { target: { value: 'live' } })
    expect(send).not.toHaveBeenCalled()
    expect(select().value).toBe('live')
  })
})
