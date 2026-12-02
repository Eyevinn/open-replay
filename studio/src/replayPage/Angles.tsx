import { useEffect, useRef, useState } from 'react'
import { WhepVideo } from '../components/WhepVideo'
import { cutToProgram, type ReplaySource } from '../lib/replayApi'
import { RpIcon, toast } from './overlays'
import { cutsPicture, NO_STICKY, sticks, switchCamera, switchPrvClip, tileFill, tileWidth, type Sticky } from './anglesLogic'
import type { ScreenId } from './viewScreens'
import { usePageKeys, type KeyMap } from './pageKeys'
import './angles.css'

export interface AnglesProps {
  /** The group id that addresses the flow the strip belongs to: the replay's for PGM, `prvGroupOf` of it for PRV (ADR-0013). */
  groupId: string
  /** The flow's own strip of sources: with PRV selected the tiles are PRV's, and follow its playhead. */
  sources: ReplaySource[]
  /** Index of the camera on program in this flow, from the shared poll. */
  program: number | null
  /** The camera now on this flow's program, after a switch of ours. */
  onProgram?: (index: number) => void
  /** What a click also changes: the loaded clip or playing entry of the active screen (#57). Left out: nothing is loaded. */
  sticky?: Sticky
  /** A source's TAMS flow id (the camera's stream id) and the source a stream id is. Not used here: the page builds `sticky` from them, since a clip's and an entry's camera are streams. */
  streamIdOf?: (index: number) => string | null
  indexOfStream?: (streamId: string) => number | null
  /** The active screen (#41). With PRV a clip loaded there is cued again on the clicked camera; otherwise a click cuts this flow's program. Default PGM. */
  screen?: ScreenId
  /** Both screens show: size the tiles to the panel's room (`tileFill`) and let them wrap. */
  fill?: boolean
  /** The other flow's strip: kept mounted so its video connections stay open, but not shown and deaf to the number keys. */
  inactive?: boolean
}

/** The Angles row (#6): one tile per camera, the one on program outlined in teal. */
export function Angles({ groupId, sources, program, onProgram, sticky = NO_STICKY, screen = 'pgm', fill = false, inactive = false }: AnglesProps) {
  const row = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  const [optimistic, setOptimistic] = useState<number | null>(null)
  const [heard, setHeard] = useState<number | null>(null)

  useEffect(() => {
    const el = row.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const panel = fill ? el.parentElement : null
    const measure = () => {
      setWidth(el.clientWidth)
      if (panel) {
        const cs = getComputedStyle(panel)
        setHeight(panel.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0))
      }
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (panel) ro.observe(panel)
    measure()
    return () => ro.disconnect()
  }, [fill])
  // A poll result is the truth again.
  useEffect(() => setOptimistic(null), [program, screen])

  const on = optimistic ?? program
  const w = width <= 0 ? 184 : fill ? tileFill(width, height, sources.length) : tileWidth(width, sources.length)

  const pick = (s: ReplaySource) => {
    if (screen === 'prv') {
      const clip = sticky.clip
      if (clip?.where === 'prv') {
        // A clip on PRV: cue it again there with this camera and save it. The picture on PGM is not touched.
        if (clip.camera === s.index) return
        setOptimistic(s.index)
        switchPrvClip(s, clip).then(
          (r) => r.toast && toast(r.toast),
          (e: unknown) => {
            setOptimistic(null)
            toast(`Could not show ${clip.name} from ${s.label}: ${e instanceof Error ? e.message : String(e)}`)
          },
        )
        return
      }
    }
    // With something loaded the click also saves its camera, so it is not skipped when the camera is already on air.
    if (s.index === on && !sticks(sticky)) return
    const cuts = cutsPicture(sticky)
    if (cuts) setOptimistic(s.index)
    switchCamera(groupId, s, on, sticky, { cut: cutToProgram }).then(
      (r) => {
        if (r.cut) onProgram?.(s.index)
        if (r.toast) toast(r.toast)
      },
      (e: unknown) => {
        setOptimistic(null)
        toast(`Could not switch to ${s.label}: ${e instanceof Error ? e.message : String(e)}`)
      },
    )
  }

  const keys: KeyMap = {}
  sources.slice(0, 9).forEach((s, i) => {
    keys[String(i + 1)] = (e) => {
      if (e.shiftKey) return false
      pick(s)
      return undefined
    }
  })
  usePageKeys(inactive ? {} : keys)

  const hearing = heard ?? on
  return (
    <div id="angles" ref={row} className={fill ? 'fill' : undefined} style={inactive ? { display: 'none' } : undefined}>
      {sources.map((s) => (
        <div
          key={s.index}
          className={`ang${s.index === on ? ' on' : ''}${s.index === hearing ? ' hear' : ''}`}
          style={{ flexBasis: w }}
          data-testid={`angle-${s.index}`}
          onClick={() => pick(s)}
        >
          <WhepVideo url={s.url} label={s.label} />
          <span className="nm">{s.label}</span>
          <span
            className="spk"
            role="button"
            aria-label={`Hear ${s.label}`}
            onClick={(e) => {
              e.stopPropagation()
              setHeard(heard === s.index ? null : s.index)
            }}
          >
            <RpIcon name="vol" size={16} />
          </span>
          <div className="m">
            <i><b style={{ height: 0 }} /></i>
            <i><b style={{ height: 0 }} /></i>
            <i><b style={{ height: 0 }} /></i>
          </div>
        </div>
      ))}
    </div>
  )
}
