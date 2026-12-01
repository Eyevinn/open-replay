import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { diffMs, epochMs } from '../lib/replayV3/ns'
import type { Command, ReplayView } from '../lib/replayV3/types'
import type { Clip } from '../model'
import { actions, useData } from '../state/store'
import { createTagStore, type TagStore } from './chipMenus'
import { CardRows, useChipOrder, type CardRowHooks } from './CardRows'
import { RpIcon, toast } from './overlays'
import { isCued, LENGTHS, loadLength, mmss, rangeFromLive, replaySpeed, saveLength } from './quickLogic'
import { saveClip, type ClippingCtl } from './useClipping'
import type { CardCtl } from './useCardClip'
import { AngleMenu } from './AngleMenu'
import { nextCamera, type CameraChoice } from './angleMenuLogic'
import { setClipMode, startDraft, useClipMode } from './clipDraft' // Tag first (#65)
import { DraftCard } from './DraftCard' // Tag first (#65)
import './quick.css'

export const SAVED_SHOW_MS = 1200

export interface QuickProps {
  groupId: string
  /** The camera going out now (its stream id), or null when none is known. */
  streamId: () => string | null
  /** The camera's display name for the card's pill. */
  cameraName: (streamId: string) => string | undefined
  /** The group's cameras in their key order, for the card's angle menu (#57). Without them the pill is plain text. */
  cameras?: CameraChoice[]
  card: CardCtl
  clipping: ClippingCtl
  /** The group's tag list (default: one for this group, read from the server). */
  tagStore?: TagStore
  /** No-op hooks for #9's and #10's menus and for stopping #10's run. */
  hooks?: CardRowHooks
  /** The screen Replay and Clip drive (#41): on PRV with no time of its own (`inert`), Replay does nothing. Cue is always PGM's (#42). Default: PGM. */
  drive?: { screen: 'prv' | 'pgm'; inert: boolean }
  /** Cue a clip where the operator is working: PRV's clip player when PRV is selected, else PGM (the page decides). Default: PGM's cameras. */
  cue?: (clip: Clip) => Promise<void> | void
}

const NO_HOOKS: CardRowHooks = {}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The panel under the program viewer (#8): Replay, Clip and the length menu, then the Last clip card. */
export function QuickPanel({ client, view, speed, setSpeed, groupId, streamId, cameraName, cameras, card, clipping, tagStore, hooks = NO_HOOKS, drive, cue }: QuickProps & { client: Pick<ReplayV3Client, 'send'>; view: ReplayView; speed: number; setSpeed: (f: number) => void }) {
  const tags = useMemo(() => tagStore ?? createTagStore(groupId), [tagStore, groupId])
  const { settings } = useData()
  const fixedTags = useChipOrder(tags, settings?.markTags ?? [])
  const [length, setLength] = useState(loadLength)
  const changeLength = (s: number) => {
    setLength(s)
    saveLength(s)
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

  const mode = useClipMode() // Tag first (#65)
  const clip = () => {
    const edge = view.range.liveEdge
    const sid = streamId()
    if (!edge) return void toast('Could not save the clip: the live edge is not known yet')
    if (mode === 'first') {
      // Tag first (#65): no save; the range waits on the draft card, and is drawn on the timeline
      const r = rangeFromLive(edge.t, length)
      const at = epochMs(edge) - length * 1000
      clipping.setRange?.(r.inT, r.outT, at)
      return startDraft({ groupId, inT: r.inT, outT: r.outT, at, clearMarks: () => clipping.clearMarks?.() })
    }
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
            <button type="button" id="qReplay" onClick={replay}>
              <RpIcon name="replay" /> Replay {length} s
            </button>
            <button type="button" id="qClip" className="teal" onClick={clip}>
              <RpIcon name="cut" /> Clip {length} s
            </button>
          </div>
          {/* Tag first (#65): the switch */}
          <div className="rp-vseg" role="group" aria-label="Clip mode" title="Tag first: pick angle and tags, then Add. Tag after: Mark Out saves at once">
            {(['first', 'after'] as const).map((m) => (
              <button key={m} type="button" className={mode === m ? 'on' : ''} aria-pressed={mode === m} onClick={() => setClipMode(m)}>
                {m === 'first' ? 'Tag first' : 'Tag after'}
              </button>
            ))}
          </div>
          <select id="qlen" aria-label="Length" title="Length for Replay and Clip" value={length} onChange={(e) => changeLength(Number(e.target.value))}>
            {LENGTHS.map((s) => (
              <option key={s} value={s}>
                {s} s
              </option>
            ))}
          </select>
        </div>
      </div>
      {mode === 'first' ? (
        <DraftCard groupId={groupId} tagStore={tags} fixed={fixedTags} streamId={streamId} cameraName={cameraName} onSaved={card.saved} />
      ) : (
      <div className="lastc" id="lastC" ref={lastc}>
        {c ? (
          <>
            <CardHeader key={c.id} clip={c} isLast={card.isLast} cameraName={cameraName} cameras={cameras ?? []} onAngle={card.pick} cued={isCued(view, c)} saved={showSaved} onSaved={flashSaved} onCue={() => {
              card.pick(c.id)
              void (cue ? Promise.resolve(cue(c)) : clipping.openClip(c).then(() => toast(`Cued ${c.name}. Space rolls it.`)))
            }} />
            <CardRows clip={c} groupId={groupId} tagStore={tags} fixed={fixedTags} onSaved={flashSaved} hooks={hooks} />
          </>
        ) : (
          <div className="none">Press Clip or Mark Out. The clip shows up here to tag and put in a playlist.</div>
        )}
      </div>
      )}
    </>
  )
}

function CardHeader({ clip, isLast, cameraName, cameras, onAngle, cued, saved, onSaved, onCue }: { clip: Clip; isLast: boolean; cameraName: (id: string) => string | undefined; cameras: CameraChoice[]; onAngle: (clipId: string) => void; cued: boolean; saved: boolean; onSaved: () => void; onCue: () => void }) {
  const [editing, setEditing] = useState(false)
  const done = useRef(false)
  // `+ Add another angle` from the card: the new clip is the card's clip, as after Clip.
  const addAngle = () => {
    const to = nextCamera(cameras, clip.streamId)
    const made = to && actions.addClipAngle(clip.id, to.streamId)
    if (!to || !made) return
    onAngle(made.clip.id)
    made.saved.then(
      (saved) => toast(`Saved ${saved.name} from ${to.label}`),
      (e: unknown) => toast(`Could not add the angle: ${why(e)}`),
    )
  }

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
        <AngleMenu variant="card" cameras={cameras} streamId={clip.streamId} name={cameraName(clip.streamId)} canAdd={nextCamera(cameras, clip.streamId) !== null} onPick={(sid) => actions.setClipCamera(clip.id, sid)} onAdd={addAngle} />
        <i />
        <span className="mono">{mmss(diffMs(clip.outT, clip.inT))}</span>
      </span>
      <span className={`lcsaved${saved ? ' show' : ''}`} data-testid="saved">
        Saved ✓
      </span>
      <button type="button" className={`lccue${cued ? ' on' : ''}`} title="Park the output on this clip's first frame, ready to roll (Space plays it)" onClick={onCue}>
        <RpIcon name="cue" size={14} /> {cued ? 'Cued' : 'Cue'}
      </button>
    </div>
  )
}
