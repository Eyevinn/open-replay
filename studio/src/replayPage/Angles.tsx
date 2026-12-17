import { useEffect, useRef, useState } from 'react'
import { LevelMeter } from '../components/LevelMeter'
import { WhepVideo } from '../components/WhepVideo'
import { loudest, type Level } from '../lib/meters/levels'
import { cutToProgram, type ReplaySource, type Strip } from '../lib/replayApi'
import { RpIcon, toast } from './overlays'
import { cutsPicture, NO_STICKY, sticks, switchCamera, switchPrvClip, switchPrvLive, type Sticky } from './anglesLogic'
import type { ScreenId } from './viewScreens'
import { useKeyHint, useShortcuts } from './useShortcuts'
import './angles.css'

export interface AnglesProps {
  /** The id that addresses the screen this strip is under: the replay's for PGM, `prvGroupOf` of it for PRV (ADR-0013). The backend maps it to the group that holds the role (ADR-0019). */
  groupId: string
  /** The flow's cameras, in strip order. */
  sources: ReplaySource[]
  /** The flow's own strip: one video of all its cameras side by side, and where each camera is in it. With PRV selected it is PRV's. Null: the flow has none and has to be started again. */
  strip: Strip | null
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
  /** Both screens show: the strip is sized to the panel's height too, so it does not push the page taller. */
  fill?: boolean
  /** The strip is being moved to another group's cameras (the active screen changed or a Take happened): the tiles are dimmed and do not take clicks or keys until it is there. */
  moving?: boolean
  /** The level of each camera's audio, keyed by player block id (`cam1`, `cam2`, ...) as Strom's replay state has it; a camera without one draws no bar. */
  levels?: Record<string, Level>
}

/** The Angles strip (#6): the one video of the cameras of the active screen's group side by side, a clickable tile over each camera, the one on program outlined in teal. */
/** The level of the camera at `index` in a group's levels: its player block is `cam<n>` in an old flow, `cama<n>` or `camb<n>` in the one flow with two groups (ADR-0019); a group's view holds only its own. */
const levelOf = (levels: Record<string, { peak: number[] }> | undefined, index: number) => levels?.[`cam${index + 1}`] ?? levels?.[`cama${index + 1}`] ?? levels?.[`camb${index + 1}`]

export function Angles({ groupId, sources, strip, program, onProgram, sticky = NO_STICKY, screen = 'pgm', fill = false, moving = false, levels }: AnglesProps) {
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
  // The camera a loaded clip or playlist entry is shown from. While a clip player is on program, `program` is that player's input, not
  // a camera, so the outlined tile is this one. A clip only open on the replay playhead (`cursor`) is not on air: the program's camera counts.
  const shownCamera = sticky.entry ? sticky.entry.camera : sticky.clip && sticky.clip.where !== 'cursor' ? sticky.clip.camera : null
  const loadedKey = sticky.entry ? `e:${sticky.entry.playlist}:${sticky.entry.clip}` : sticky.clip && sticky.clip.where !== 'cursor' ? `c:${sticky.clip.where}:${sticky.clip.name}` : ''
  // A poll result is the truth again, and so is a different clip or entry, or the same one shown from another camera.
  useEffect(() => setOptimistic(null), [program, screen, loadedKey, shownCamera])

  // Only while a clip player is on program: a camera the operator cut to wins, whatever is still loaded.
  const programIsCamera = program !== null && sources.some((x) => x.index === program)
  const on = optimistic ?? (!programIsCamera && shownCamera !== null && shownCamera >= 0 ? shownCamera : program)
  // The strip keeps its picture's proportions: as wide as the row, or, when the panel is short, as wide as its height allows.
  const stripWidth = !strip ? 0 : fill && height > 0 && width > 0 ? Math.min(width, (height * strip.width) / strip.height) : width

  const pick = (s: ReplaySource) => {
    if (moving) return // the tiles are still the other group's cameras
    if (sticky.playlistLive) {
      // A playlist is cued or playing on this screen: release it and show this camera live (not the entry's range).
      setOptimistic(s.index)
      switchPrvLive(groupId, s, sticky.playlistLive.release, { cut: cutToProgram }).then(
        () => onProgram?.(s.index),
        (e: unknown) => {
          setOptimistic(null)
          toast(`Could not switch to ${s.label}: ${e instanceof Error ? e.message : String(e)}`)
        },
      )
      return
    }
    if (screen === 'prv') {
      const clip = sticky.clip
      if (clip?.where === 'prv') {
        // A clip on PRV: point the clip player at this camera, where it stands (the clip's own camera is not changed). The picture on PGM is not touched.
        if (s.index === on) return // already showing it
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

  const keys: Record<string, () => void> = {}
  sources.slice(0, 9).forEach((s, i) => {
    keys[`camera.${i + 1}`] = () => pick(s)
  })
  useShortcuts(moving ? {} : keys)
  const keyHint = useKeyHint()
  // The camera's name with its key; no title at all while it has no key.
  const camTitle = (s: (typeof sources)[number]) => {
    const i = sources.indexOf(s)
    return i < 9 ? keyHint(s.label, `camera.${i + 1}`) : undefined
  }

  const hearing = heard ?? on
  const tiles = strip ? strip.tiles.flatMap((t) => { const s = sources.find((x) => x.index === t.index); return s ? [{ t, s }] : [] }) : []
  return (
    <div id="angles" ref={row} className={`${fill ? 'fill' : ''}${moving ? ' moving' : ''}`.trim() || undefined}>
      {strip && (
        <div className="strip" data-testid="strip" style={{ aspectRatio: `${strip.width} / ${strip.height}`, width: stripWidth > 0 ? stripWidth : '100%' }}>
          <WhepVideo url={strip.url} label="Cameras" />
          {tiles.map(({ t, s }) => (
            <div
              key={s.index}
              className={`ang${s.index === on ? ' on' : ''}${s.index === hearing ? ' hear' : ''}`}
              style={{ left: `${(t.x / strip.width) * 100}%`, top: `${(t.y / strip.height) * 100}%`, width: `${(t.width / strip.width) * 100}%`, height: `${(t.height / strip.height) * 100}%` }}
              data-testid={`angle-${s.index}`}
              title={camTitle(s)}
              onClick={() => pick(s)}
            >
              <span className="nm">{s.label}</span>
              {loudest(levelOf(levels, s.index)?.peak) !== null && <LevelMeter className="ang-lvl" orientation="horizontal" label={`${s.label} level`} peak={[loudest(levelOf(levels, s.index)?.peak)!]} />}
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
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
