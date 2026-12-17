import type { KeyboardEvent } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { diffMs, epochMs } from '../lib/replayV3/ns'
import type { Command, ReplayView } from '../lib/replayV3/types'
import type { Clip } from '../model'
import { actions, useData } from '../state/store'
import { createTagStore, type TagStore } from './chipMenus'
import { CardRows, useChipOrder, type CardRowHooks } from './CardRows'
import { RpIcon, toast } from './overlays'
import { LENGTHS, loadLength, startLength, mmss, rangeFromLive, replaySpeed, saveLength } from './quickLogic'
import { useKeyHint, useKeyTitle, useShortcuts } from './useShortcuts'
import { saveClip, type ClippingCtl } from './useClipping'
import type { CardCtl } from './useCardClip'
import { cameraText } from './cameraLabelLogic'
import './quick.css'

export const SAVED_SHOW_MS = 1200

export interface QuickProps {
  groupId: string
  /** The camera going out now (its stream id), or null when none is known. */
  streamId: () => string | null
  /** The camera's display name for the card's pill. */
  cameraName: (streamId: string) => string | undefined
  card: CardCtl
  clipping: ClippingCtl
  /** The group's tag list (default: one for this group, read from the server). */
  tagStore?: TagStore
  /** No-op hooks for #9's and #10's menus and for stopping #10's run. */
  hooks?: CardRowHooks
  /** The screen Replay and Clip drive (#41): on PRV with no time of its own (`inert`), Replay does nothing. Default: PGM. */
  drive?: { screen: 'prv' | 'pgm'; inert: boolean }
}

const NO_HOOKS: CardRowHooks = {}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The panel under the program viewer (#8): Replay, Clip and the length toggle, then the Last clip card. */
export function QuickPanel({ client, view, speed, setSpeed, groupId, streamId, cameraName, card, clipping, tagStore, hooks = NO_HOOKS, drive }: QuickProps & { client: Pick<ReplayV3Client, 'send'>; view: ReplayView; speed: number; setSpeed: (f: number) => void }) {
  const tags = useMemo(() => tagStore ?? createTagStore(groupId), [tagStore, groupId])
  const { settings } = useData()
  const fixedTags = useChipOrder(tags, settings?.markTags ?? [])
  const lengths = settings?.replayLengths ?? LENGTHS
  const [picked, setLength] = useState(() => loadLength(lengths))
  // A picked length that is no longer a button (Settings changed the list) falls back to the start length.
  const length = lengths.includes(picked) ? picked : startLength(null, lengths)
  const changeLength = (s: number) => {
    setLength(s)
    saveLength(s)
  }

  // The arrows move the choice and stop here: ArrowLeft and ArrowRight are the page's transport keys.
  const lengthKeys = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.stopPropagation()
    e.preventDefault()
    const next = lengths[(lengths.indexOf(length) + step + lengths.length) % lengths.length]!
    changeLength(next)
    const radios = e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')
    radios[lengths.indexOf(next)]?.focus()
  }

  const send = async (cmd: Command) => {
    try {
      await client.send(cmd)
    } catch (e) {
      toast(`Could not send: ${why(e)}`)
    }
  }

  const replay = () => {
    if (drive?.inert) return // PRV on a camera has no time to go back in
    if (drive?.screen !== 'prv') clipping.leave() // closes PGM's open clip (and its cue); PRV's clip is not this panel's
    const to = replaySpeed(speed)
    if (to !== speed) setSpeed(to)
    void send({ cmd: 'seek', to: { from_live_ms: length * 1000 }, speed: to })
  }

  const clip = () => {
    const edge = view.range.liveEdge
    const sid = streamId()
    if (!edge) return void toast('Could not save the clip: the live edge is not known yet')
    if (!sid) return void toast('Could not save the clip: no camera is selected')
    const r = rangeFromLive(edge.t, length)
    void saveClip({ groupId, streamId: sid, inT: r.inT, outT: r.outT, at: epochMs(edge) - length * 1000 }).then(
      (c) => {
        card.saved(c)
        toast(`Saved Clip ${c.number}`)
      },
      (e: unknown) => toast(`Could not save the clip: ${why(e)}`),
    )
  }

  // The keys of Replay, Clip and the length choice (Settings, Shortcuts); the page's other keys are not affected.
  const keyTitle = useKeyTitle()
  const keyHint = useKeyHint()
  const lengthKeys2: Record<string, () => void> = {}
  lengths.slice(0, 4).forEach((s, i) => (lengthKeys2[`length.${i + 1}`] = () => changeLength(s)))
  useShortcuts({ replay, clip, ...lengthKeys2 })

  // "Saved ✓": full at once, 1.2 s, then the CSS fades it over 0.4 s.
  const [showSaved, setShowSaved] = useState(false)
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flashSaved = useCallback(() => {
    clearTimeout(savedTimer.current)
    setShowSaved(true)
    savedTimer.current = setTimeout(() => setShowSaved(false), SAVED_SHOW_MS)
  }, [])
  useEffect(() => () => clearTimeout(savedTimer.current), [])

  // The saved-clip flash: restarts the CSS animation each time a clip is saved.
  const lastc = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = lastc.current
    if (!el || card.flash === 0) return
    el.classList.remove('flash')
    void el.offsetWidth
    el.classList.add('flash')
  }, [card.flash])

  const c = card.clip
  return (
    <>
      <div className="phead">
        <div className="qline">
          <div className="qbtns">
            <button type="button" id="qReplay" title={keyTitle('Replay', 'replay')} onClick={replay}>
              <RpIcon name="replay" /> Replay {length} s
            </button>
            <button type="button" id="qClip" className="teal" title={keyTitle('Clip', 'clip')} onClick={clip}>
              <RpIcon name="cut" /> Clip {length} s
            </button>
          </div>
          <div id="qlen" role="radiogroup" aria-label="Length for Replay and Clip" onKeyDown={lengthKeys}>
            {lengths.map((s, i) => (
              <button key={s} type="button" role="radio" title={i < 4 ? keyHint(`${s} seconds`, `length.${i + 1}`) : undefined} aria-checked={s === length} aria-label={`${s} seconds`} tabIndex={s === length ? 0 : -1} className={s === length ? 'on' : undefined} onClick={() => changeLength(s)}>
                {s}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="lastc" id="lastC" ref={lastc}>
        {c ? (
          <>
            <CardHeader key={c.id} clip={c} isLast={card.isLast} cameraName={cameraName} saved={showSaved} onSaved={flashSaved} />
            <CardRows clip={c} groupId={groupId} tagStore={tags} fixed={fixedTags} onSaved={flashSaved} hooks={hooks} keys />
          </>
        ) : (
          <div className="none">Press Clip or Mark Out. The clip shows up here to tag and put in a playlist.</div>
        )}
      </div>
    </>
  )
}

function CardHeader({ clip, isLast, cameraName, saved, onSaved }: { clip: Clip; isLast: boolean; cameraName: (id: string) => string | undefined; saved: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false)
  const done = useRef(false)
  const cam = cameraText(cameraName(clip.streamId), clip.streamId)
  const finish = (text: string, save: boolean) => {
    if (done.current) return
    done.current = true
    setEditing(false)
    const name = text.trim()
    if (!save || !name || name === clip.name) return
    actions.renameClip(clip.id, name).then(onSaved, (e: unknown) => toast(`Could not save the clip: ${why(e)}`))
  }

  return (
    <div className="lcn" title="Double-click the name to rename">
      <span className="lcl">{isLast ? 'Last clip' : 'Selected'}</span>
      {editing ? (
        <input
          autoFocus
          aria-label="Clip name"
          defaultValue={clip.name}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            e.stopPropagation() // typing in a field never triggers page shortcuts
            if (e.key === 'Enter') finish(e.currentTarget.value, true)
            else if (e.key === 'Escape') finish('', false)
          }}
          onBlur={(e) => finish(e.currentTarget.value, true)}
        />
      ) : (
        <b
          onDoubleClick={() => {
            done.current = false
            setEditing(true)
          }}
        >
          {clip.name}
        </b>
      )}
      <span className="lcm">
        <span className="cam lcc" title={cam.title}>
          {cam.text}
        </span>
        <i />
        <span className="mono">{mmss(diffMs(clip.outT, clip.inT))}</span>
      </span>
      <span className={`lcsaved${saved ? ' show' : ''}`} data-testid="saved">
        Saved ✓
      </span>
    </div>
  )
}
