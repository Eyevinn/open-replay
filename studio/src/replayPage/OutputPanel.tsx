import { useMemo, useState } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import type { Clip, EndAction } from '../model'
import { actions, useData } from '../state/store'
import type { ClippingCtl } from './useClipping'
import type { PlaylistCtl } from './usePlaylistCtl'
import { outAfter, outputState } from './outputLogic'
import { useOutputSettings } from './useOutputSettings'
import { toast } from './overlays'
import { ExportQueue } from './ExportQueue'
import type { SideTab } from './clipsTabLogic'
import './output.css'

const OPTIONS: [EndAction, string][] = [
  ['freeze', 'Hold last frame'],
  ['live', 'Back to live'],
  ['loop', 'Loop'],
]

/**
 * The Output panel (#11), reporting the program (on-air) role (#106): what is cued, what plays, what happens at a clip's end and how long a clip runs past Out.
 * Worked out from Strom's state (`motion.cue`, `live`, `speed`, the cursor), the open clip and the playlist run's `index`.
 * With the Playlist tab showing, or a run going, "At clip end" is the open playlist's own `endAction` (kept on the server; a run
 * going takes a change at once, ADR-0016); otherwise it is the per-browser setting for a single clip.
 */
export function OutputPanel({
  client,
  view,
  clipping,
  playlist = null,
  tab,
  prv = null,
  runOnAir = true,
}: {
  client: Pick<ReplayV3Client, 'send'>
  /** PGM's player (the program role). */
  view: ReplayView
  /** The clip PGM holds. */
  clipping: Pick<ClippingCtl, 'open'>
  playlist?: PlaylistCtl | null
  tab: SideTab
  /** PRV's player and the clip it holds; Cued falls back to PRV's cue when PGM has none. */
  prv?: { view: ReplayView; open: Clip | null } | null
  /** False when the playlist run is on PRV: it is not on air, so Playing clip does not name its entry. */
  runOnAir?: boolean
}) {
  const set = useOutputSettings(view.grid.outputFrameNs)
  const { clips } = useData()
  const open = clipping.open
  // The playlist the run is on names "Playing clip" and "Next", also while another playlist is open in the tab (#213). With no run it is the open one.
  const playing = playlist?.playing ?? null
  const running = playing !== null
  const pl = playing ?? playlist?.open ?? null
  // "At clip end" is the endAction of the playlist the tab shows, else of the one that runs.
  const edited = tab === 'playlist' ? (playlist?.open ?? pl) : pl
  const inPlaylist = pl !== null && (tab === 'playlist' || running)

  const names = useMemo(() => {
    const byId = new Map(clips.map((c) => [c.id, c.name]))
    return (i: number) => (pl ? (byId.get(pl.items[i]?.clipId ?? '') ?? null) : null)
  }, [clips, pl])
  const now = running ? playlist!.runNow : null
  const len = pl?.items.length ?? 0
  const nextIndex = now === null ? null : now + 1 < len ? now + 1 : pl?.endAction === 'loop' && len > 0 ? 0 : null
  const state = outputState(view, open, { now: now === null ? null : names(now), next: nextIndex === null ? null : names(nextIndex), onAir: runOnAir }, prv)

  const end: EndAction = inPlaylist ? (edited!.endAction ?? 'freeze') : set.endAction

  /** A single clip is playing: Strom holds its cue and moves. A change goes to it as a new `play` with the same speed. */
  const resend = (endAction: EndAction, frames: number) => {
    const { cue, speed } = view.motion
    if (inPlaylist || !open || !cue || !speed) return
    void Promise.resolve(client.send({ cmd: 'play', speed, until: { t: outAfter(open.outT, frames, set.frameNs) }, end_action: endAction })).catch((e: unknown) => toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))
  }

  const onEnd = (a: EndAction) => {
    if (inPlaylist) return actions.updatePlaylist(edited!.id, { endAction: a }) // saved on the server, which passes it to a run in progress at once
    set.setEndAction(a)
    resend(a, set.frames)
  }

  // What is typed stays as typed while the field has the focus; the stored frames show again when it is left.
  const [draft, setDraft] = useState<string | null>(null)
  const onSeconds = (text: string) => {
    setDraft(text)
    const f = set.setSeconds(Number(text))
    if (text.trim() !== '' && f !== null) resend(end, f)
  }

  return (
    <>
      <div className="phead">
        <h2>Output</h2>
      </div>
      <div className="ugrid">
        <div>
          <span>Cued</span>
          <b id="uQ" className={state.cued.amber ? 'cued' : undefined}>
            {state.cued.text}
          </b>
        </div>
        <div>
          <span>Playing clip</span>
          <b id="uP">{state.playing}</b>
        </div>
        <div>
          <span>At clip end</span>
          <select className="plain" id="uEnd" aria-label="At clip end" value={end} onChange={(e) => onEnd(e.target.value as EndAction)}>
            {OPTIONS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <span>Seconds after</span>
          <input
            className="plain"
            id="uFa"
            type="number"
            min={0}
            max={10}
            step={0.1}
            aria-label="Seconds after"
            value={draft ?? set.shown}
            onChange={(e) => onSeconds(e.target.value)}
            onBlur={() => setDraft(null)}
          />
        </div>
      </div>
      <ExportQueue />
    </>
  )
}
