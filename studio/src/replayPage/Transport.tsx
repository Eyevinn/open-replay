import { useEffect, useRef } from 'react'
import { UndoBar, useUndoOffer } from './useUndo'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { Command, ReplayView } from '../lib/replayV3/types'
import type { MarksCtl } from './useMarks'
import type { ClippingCtl } from './useClipping'
import { RpIcon, toast } from './overlays'
import { useKeyTitle, useShortcuts } from './useShortcuts'
import { isScrubbing, positionOf } from './position'
import './transport.css'

/** A jump that lands within this many ms of the live point goes live instead. */
const NEAR_LIVE_MS = 50
/** How long J or L must be held with K before it plays in slow motion. */
export const SLOW_HOLD_MS = 300
const FRAME_FALLBACK_MS = 40
/** The top J and L shuttle step, as a factor (4 is 400 %; 3 gives 300 %). The Speed fader stays at 200 %. */
export const SHUTTLE_TOP = 4
/** The shuttle steps, 1x up to the top: each press of the same key moves one step up and stays at the top. */
export const SHUTTLE_STEPS: readonly number[] = [...new Set([1, 2, SHUTTLE_TOP].filter((x) => x <= SHUTTLE_TOP))]

export interface TransportProps {
  client: Pick<ReplayV3Client, 'send'>
  view: ReplayView
  /** The fader's set speed (a factor, 1 is normal, negative after J). Page state. Play from pause ignores it and sets it back to 1. */
  resumeSpeed: number
  /** Moves the fader's cap at once (J, L, Back to live, Play from pause). */
  setResumeSpeed: (factor: number) => void
  /** The group's marks (#7): the ◀ ◆ ▶ group and the keys M, [ and ]. Without it neither is there. */
  marks?: MarksCtl
  /** Mark In and Mark Out (#7): the two buttons and the keys I and O. Without it neither is there. */
  clipping?: ClippingCtl
  /** The screen these controls drive, said in words in the Play button's title (its colour alone is not enough). */
  screen?: 'pgm' | 'prv'
  /** The saved speed of the clip open on this screen (ADR-0015), when it is not 1: Space then plays it at that speed. Left out or 1: Space plays at 1x (#73). */
  clipSpeed?: number
  /** The cameras' group behind the strip, when `client` is a clip player on program (#204): Back to live lets it go and sends it live too, so no source stays at a mark. */
  strip?: Pick<ReplayV3Client, 'send'>
  /**
   * A one-shot (#194): the key bound to Play / pause rolls this other screen's player instead of the one driven here (with only PRV on view, after a
   * Cue that went to PGM). `done` is called once it has rolled. The Play / pause button, Shift+Space and every other control are not affected.
   */
  spaceTo?: { client: Pick<ReplayV3Client, 'send'>; speed: number; setSpeed: (factor: number) => void; done: () => void }
}

/** The transport row (-10 s ... Back to live) and the keys that do the same (Space, N, J K L, arrows). Take is not here: it sits in the top-right controls row (ADR-0019). */
export function Transport({ client, view, setResumeSpeed, marks, clipping, screen, clipSpeed, spaceTo, strip }: TransportProps) {
  const { live, speed } = view.motion
  const isLive = live === true
  const playing = isLive || (speed !== null && speed !== 0)
  const pos = positionOf(view)
  // Space (Play from pause) plays forward at 1x, whatever J, K+J, L or the fader set before, and the set speed goes back to 1. The exception (ADR-0015): a clip open with a saved speed other than 1 plays at that speed.
  const kHeld = useRef(false)
  const jogKeys = useRef(new Set<string>()) // J / L presses that began while K was down
  const slow = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => void (slow.current && clearTimeout(slow.current)), [])

  const send = (cmd: Command) => {
    void Promise.resolve(client.send(cmd)).catch((e: unknown) => toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))
  }
  const cancelSlow = () => {
    if (slow.current) clearTimeout(slow.current)
    slow.current = null
  }

  const goLive = () => {
    if (isLive) return
    clipping?.leave() // Back to live, N, Shift+Space and a jump into live end the clip edit
    setResumeSpeed(1)
    // A group that follows its clip player refuses `live` (409): let go first. Not following is refused too, and is fine.
    // Wait for it, so that the REST fallback cannot deliver `live` first.
    void (async () => {
      const quiet = (c: Pick<ReplayV3Client, 'send'>, cmd: Command) => Promise.resolve(c.send(cmd)).catch(() => undefined)
      // The strip's group first, when it is another one than the driven player: it may follow it, and a mark navigation moved it too.
      if (strip && strip !== client) {
        await quiet(strip, { cmd: 'unfollow' })
        await quiet(strip, { cmd: 'live' })
      }
      await Promise.resolve(client.send({ cmd: 'unfollow' })).catch(() => undefined)
      send({ cmd: 'live' }) // no margin: Strom keeps the group's own (ADR-0008)
    })()
  }
  /** Move the playhead by `ms`: the buttons' and Shift+arrows' rule. */
  const jump = (ms: number) => {
    if (isScrubbing()) return
    if (ms > 0) {
      if (isLive) return
      if (pos.known && pos.cursorMs + ms >= pos.liveMs - NEAR_LIVE_MS) return goLive()
    }
    // no lower than the start of the recording
    const rel = Math.round(pos.known && ms < 0 ? Math.max(ms, -pos.cursorMs) : ms)
    if (isLive) send({ cmd: 'pause' }) // from live the output pauses at the new point
    send({ cmd: 'seek', to: { rel_ms: rel } })
  }
  const togglePlay = () => {
    if (isScrubbing()) return
    if (playing) return send({ cmd: 'pause' })
    const rate = clipSpeed && clipSpeed > 0 && clipSpeed < 1 ? clipSpeed : 1
    setResumeSpeed(rate)
    const play = () => send({ cmd: 'play', speed: rate })
    // Strom drops a cue when the playhead left In..Out: in edit mode it is cued again, back on the playhead, first.
    if (clipping?.open) void clipping.preparePlay(view.motion.cursor?.at.t ?? null).then(play)
    else play()
  }
  const rollSpaceTo = () => {
    if (!spaceTo) return
    spaceTo.done()
    spaceTo.setSpeed(spaceTo.speed)
    void Promise.resolve(spaceTo.client.send({ cmd: 'play', speed: spaceTo.speed })).catch((e: unknown) => toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))
  }
  const frameMs = view.grid.outputFrameNs ? view.grid.outputFrameNs / 1e6 : FRAME_FALLBACK_MS
  const step = (dir: 1 | -1) => {
    if (isScrubbing()) return
    if (dir > 0) {
      if (isLive) return
      if (pos.known && pos.cursorMs + frameMs >= pos.liveMs - NEAR_LIVE_MS) return goLive()
    }
    if (playing && !isLive) return jump(dir * frameMs) // playing goes on
    send({ cmd: 'jog', frames: dir })
  }
  const shuttle = (dir: 1 | -1) => {
    if (dir > 0 && isLive) return toast('Already live')
    const cur = playing && !isLive ? (speed ?? 0) : 0
    const more = Math.sign(cur) === dir && Math.abs(cur) >= 1
    const up = more ? SHUTTLE_STEPS.find((x) => x > Math.abs(cur)) : undefined
    const next = (more ? (up ?? SHUTTLE_TOP) : 1) * dir
    setResumeSpeed(next)
    send({ cmd: 'speed', speed: next })
    toast(`${dir > 0 ? '▶' : '◀'} ${Math.abs(next)}x`)
  }
  const jkl = (key: 'j' | 'l') => ({
    down: (e: KeyboardEvent) => {
      if (e.repeat) return
      const dir = key === 'l' ? 1 : -1
      if (!kHeld.current) return shuttle(dir)
      jogKeys.current.add(key)
      send({ cmd: 'jog', frames: dir })
      cancelSlow()
      slow.current = setTimeout(() => {
        slow.current = null
        if (kHeld.current && jogKeys.current.has(key)) {
          setResumeSpeed(0.25 * dir)
          send({ cmd: 'speed', speed: 0.25 * dir })
        }
      }, SLOW_HOLD_MS)
    },
    up: () => {
      if (!jogKeys.current.delete(key)) return
      cancelSlow()
      send({ cmd: 'pause' })
    },
  })
  // A focused range slider (the volume) keeps its arrows.
  const onSlider = (e: KeyboardEvent) => (e.target as HTMLElement | null)?.closest?.('input[type="range"]') != null
  const arrow = (dir: 1 | -1, big: boolean) => (e: KeyboardEvent) => {
    if (onSlider(e)) return false
    if (big) jump(dir * 10_000)
    else step(dir)
    return undefined
  }

  useShortcuts({
    play: (e: KeyboardEvent) => (spaceTo ? (e.repeat ? undefined : rollSpaceTo()) : togglePlay()),
    live: goLive,
    jogBack: jkl('j'),
    jogFwd: jkl('l'),
    jogStop: {
      down: (e) => {
        if (e.repeat) return
        kHeld.current = true
        send({ cmd: 'pause' })
      },
      up: () => {
        kHeld.current = false
        cancelSlow()
      },
    },
    stepBack: arrow(-1, false),
    stepFwd: arrow(1, false),
    jumpBack10: arrow(-1, true),
    jumpFwd10: arrow(1, true),
    jumpBack1: () => jump(-1_000),
    jumpFwd1: () => jump(1_000),
    ...(marks ? { dropMark: () => marks.drop(), prevMark: () => marks.step(-1), nextMark: () => marks.step(1) } : {}),
    ...(clipping ? { markIn: () => clipping.markIn(), markOut: () => clipping.markOut() } : {}),
  })
  const keyTitle = useKeyTitle()

  // Clear marks (#206): the marks of the screen the arrows work on go at once, and a bar offers Undo for 5 s (ADR-0016). It stays with that screen.
  const [cleared, setCleared] = useUndoOffer<{ screen?: 'pgm' | 'prv'; count: number; undo: () => void }>()
  useEffect(() => setCleared((c) => (c && c.screen !== screen ? null : c)), [screen, setCleared])
  const clearMarks = () => {
    if (!marks) return
    const count = marks.marks.length
    const undo = marks.clear()
    if (undo) setCleared({ screen, count, undo })
  }

  return (
    <>
      <div className="rp-transport">
        <button type="button" title={keyTitle('Jump back 10 s', 'jumpBack10')} onClick={() => jump(-10_000)}>
          -10 s
        </button>
        <button type="button" title={keyTitle('Jump back 1 s', 'jumpBack1')} onClick={() => jump(-1_000)}>
          -1 s
        </button>
        <button type="button" className="play" id="playBtn" title={`${keyTitle('Play / pause', 'play')}${screen ? ` · drives ${screen.toUpperCase()}` : ''}`} aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay}>
          <RpIcon name={playing ? 'pause' : 'play'} size={20} />
        </button>
        <button type="button" title={keyTitle('Jump forward 1 s', 'jumpFwd1')} onClick={() => jump(1_000)}>
          +1 s
        </button>
        <button type="button" title={keyTitle('Jump forward 10 s', 'jumpFwd10')} onClick={() => jump(10_000)}>
          +10 s
        </button>
        <button type="button" id="liveBtn" className={isLive ? undefined : `behind${screen ? ` ${screen}` : ''}`} title={keyTitle('Back to live', 'live')} disabled={isLive} onClick={goLive}>
          Back to live
        </button>
        {marks && (
          <span className="mkgrp">
            <button type="button" id="mkClear" title="Clear all marks" aria-label="Clear all marks" disabled={marks.marks.length === 0} onClick={clearMarks}>
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7M10.5 10.5v6M13.5 10.5v6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button type="button" id="mkPrev" title={keyTitle('Previous mark', 'prevMark')} aria-label="Previous mark" onClick={() => marks.step(-1)}>
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M17 4.5v15L4.5 12z" fill="currentColor" />
              </svg>
            </button>
            <button type="button" id="mkAdd" title={`${keyTitle('Drop a mark here', 'dropMark')}. Click a mark on the timeline to go there, right-click to delete it.`} aria-label="Drop a mark" onClick={() => marks.drop()}>
              ◆
            </button>
            <button type="button" id="mkNext" title={keyTitle('Next mark', 'nextMark')} aria-label="Next mark" onClick={() => marks.step(1)}>
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 4.5v15L19.5 12z" fill="currentColor" />
              </svg>
            </button>
          </span>
        )}
        {clipping && (
          <>
            <button type="button" id="markIn" className={clipping.inT !== null ? 'set' : undefined} title={keyTitle('Mark In', 'markIn')} onClick={() => clipping.markIn()}>
              Mark In
            </button>
            <button type="button" id="markOut" title={`${keyTitle('Mark Out', 'markOut')}. With Mark In set, this saves the clip.`} onClick={() => clipping.markOut()}>
              Mark Out
            </button>
          </>
        )}
      </div>
      {cleared && <UndoBar text={`${cleared.count === 1 ? '1 mark' : `${cleared.count} marks`} cleared`} onUndo={() => (cleared.undo(), setCleared(null))} />}
    </>
  )
}
