import { useEffect, useRef, useState } from 'react'
import { WhepVideo } from '../components/WhepVideo'
import { setPreview, take, type ReplaySource } from '../lib/replayApi'
import { RpIcon, toast } from './overlays'
import { switchCamera, tileWidth, type Sticky } from './anglesLogic'
import { usePageKeys, type KeyMap } from './pageKeys'
import './angles.css'

export interface AnglesProps {
  groupId: string
  sources: ReplaySource[]
  /** Index of the camera on program, from the shared poll. */
  program: number | null
  /** The camera now on program, after a switch of ours. */
  onProgram?: (index: number) => void
  sticky?: Sticky
}

const NO_STICKY: Sticky = { clip: null, entry: null }

/** The Angles row (#6): one tile per camera, the one on program outlined in teal. */
export function Angles({ groupId, sources, program, onProgram, sticky = NO_STICKY }: AnglesProps) {
  const row = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [optimistic, setOptimistic] = useState<number | null>(null)
  const [heard, setHeard] = useState<number | null>(null)

  useEffect(() => {
    const el = row.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  // A poll result is the truth again.
  useEffect(() => setOptimistic(null), [program])

  const on = optimistic ?? program
  const w = width > 0 ? tileWidth(width, sources.length) : 184

  const pick = (s: ReplaySource) => {
    if (s.index === on) return
    setOptimistic(s.index)
    switchCamera(groupId, s, on, sticky, { setPreview, take }).then(
      (r) => {
        onProgram?.(s.index)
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
  usePageKeys(keys)

  const hearing = heard ?? on
  return (
    <div id="angles" ref={row}>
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
