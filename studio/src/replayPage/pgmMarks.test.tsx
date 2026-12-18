import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

// #204: in PGM mode going to a mark must move the player that feeds PGM (and the strip), and Back to live must bring both back.
let stored: Mark[] = []
vi.mock('../state/store', () => ({
  actions: { addMark: () => 'x', deleteMark: () => undefined },
  useData: () => ({ settings: {}, marks: stored }),
}))

import { resetOverlays } from './overlays/overlayStore'
import { Timeline } from './Timeline'
import { Transport } from './Transport'
import { useMarks } from './useMarks'
import { fakeReplayClient, makeView } from './testView'

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * (SEC / 1000n)).toString()
const utc = (s: number) => new Date(Date.parse('2026-01-01T10:00:00.000Z') + s * 1000).toISOString()
const inst = (s: number) => ({ t: ns(s), utc: utc(s) })
const mk = (id: string, s: number): Mark => ({ id, groupId: 'g1', t: ns(s), at: 0 })

function viewAt(playheadS: number, speed = 0): ReplayView {
  const v = makeView({ motion: { live: false, speed, cursor: { at: inst(playheadS), frame: null } } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}
const seekTo = (s: number) => ({ cmd: 'seek', to: { t: ns(s) }, speed: 0 })
const flush = () => act(async () => void (await Promise.resolve()))
const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init)

/**
 * `program` is what feeds PGM: 'camera' (the cameras' client is the program client) or a clip player that is paused or playing.
 * The page's wiring (RunningReplay) is: marks made on the cameras' client, going to them by the program client with the cameras as strip.
 */
function setup(program: 'camera' | 'clip-paused' | 'clip-playing') {
  const cams = fakeReplayClient(viewAt(1000))
  const clip = fakeReplayClient(viewAt(1000, program === 'clip-playing' ? 1 : 0))
  const onClip = program !== 'camera'
  const feed = onClip ? clip : cams
  const Host = () => {
    const marks = useMarks('g1', cams.client, cams.client.getView(), undefined, onClip ? { client: clip.client, view: feed.client.getView(), strip: cams.client } : undefined)
    return (
      <>
        <Timeline client={feed.client} view={feed.client.getView()} marks={marks} />
        <Transport client={feed.client} view={feed.client.getView()} resumeSpeed={1} setResumeSpeed={() => {}} marks={marks} strip={onClip ? cams.client : undefined} />
      </>
    )
  }
  render(<Host />)
  const bar = document.getElementById('bar')!
  bar.getBoundingClientRect = () => ({ left: 0, width: 400, right: 400, top: 0, bottom: 18, height: 18, x: 0, y: 0, toJSON() {} })
  bar.setPointerCapture = vi.fn()
  return { cams: cams.send, clip: clip.send, feed: feed.send }
}

beforeEach(() => {
  stored = [mk('m1', 500), mk('m2', 1800)]
  localStorage.clear()
  localStorage.setItem('open-replay.replay.timelineWindow', '0')
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
})

describe.each(['camera', 'clip-paused', 'clip-playing'] as const)('PGM with %s', (program) => {
  const onClip = program !== 'camera'
  /** The seek reaches the player that feeds PGM; with a clip player the strip's cameras get it too, and the other way round nothing is sent twice. */
  const expectSeek = (s: ReturnType<typeof setup>, at: number) => {
    expect(s.feed.mock.calls).toEqual([[seekTo(at)]])
    if (onClip) expect(s.cams.mock.calls).toEqual([[seekTo(at)]])
  }
  it('the next mark button', () => {
    const s = setup(program)
    fireEvent.click(screen.getByLabelText('Next mark'))
    expectSeek(s, 1800)
  })
  it('the previous mark button and the [ key', () => {
    const s = setup(program)
    fireEvent.click(screen.getByLabelText('Previous mark'))
    expectSeek(s, 500)
  })
  it('the ] key', () => {
    const s = setup(program)
    key({ key: ']', code: 'BracketRight' })
    expectSeek(s, 1800)
  })
  it('a click on a mark on the timeline', () => {
    const s = setup(program)
    fireEvent.pointerDown(document.querySelector('#bar .mk[data-mk="m2"]')!, { button: 0, clientX: 10, pointerId: 1 })
    expectSeek(s, 1800)
  })
  it('N and the button send live to the group the navigation seeked and to the strip', async () => {
    const s = setup(program)
    fireEvent.click(screen.getByLabelText('Next mark'))
    key({ key: 'n', code: 'KeyN' })
    await flush()
    fireEvent.click(screen.getByText('Back to live'))
    await flush()
    const live = (m: typeof s.feed) => m.mock.calls.map((c) => (c[0] as { cmd: string }).cmd).filter((c) => c === 'live').length
    expect(live(s.feed)).toBe(2)
    if (onClip) expect(live(s.cams)).toBe(2)
    // the strip lets go of the player first, then goes live
    if (onClip) expect(s.cams.mock.calls.map((c) => (c[0] as { cmd: string }).cmd).slice(1, 3)).toEqual(['unfollow', 'live'])
  })
})

describe('PRV is as before', () => {
  it('own marks seek only PRV\'s own client', () => {
    const prv = fakeReplayClient(viewAt(1000))
    const other = fakeReplayClient(viewAt(1000))
    const Host = () => {
      const marks = useMarks('g1', prv.client, prv.client.getView())
      return <Transport client={prv.client} view={prv.client.getView()} resumeSpeed={1} setResumeSpeed={() => {}} marks={marks} />
    }
    render(<Host />)
    fireEvent.click(screen.getByLabelText('Next mark'))
    fireEvent.click(screen.getByText('Back to live'))
    expect(prv.send.mock.calls[0]).toEqual([seekTo(1800)])
    expect(other.send).not.toHaveBeenCalled()
  })
})
