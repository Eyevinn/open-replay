import { useMemo, useState } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import type { Clip, EndAction } from '../model'
import { actions, useData } from '../state/store'
import type { ClippingCtl } from './useClipping'
import type { PlaylistCtl } from './usePlaylistCtl'
import { endLabel, outputState } from './outputLogic'
import { resendPlay, useOutputSettings } from './useOutputSettings'
import { ExportQueue } from './ExportQueue'
import { ImportQueue } from './ImportQueue'
import type { SideTab } from './clipsTabLogic'
import './output.css'

/**
 * The Output panel (#11), reporting the program (on-air) role (#106): what is cued, what plays, what happens at a clip's end and how long a clip runs past Out.
 * Worked out from Strom's state (`motion.cue`, `live`, `speed`, the cursor), the open clip and the playlist run's `index`.
 * "At clip end" is read-only here: the value in force, the open playlist's own `endAction` with the Playlist tab showing or a run going,
 * otherwise the replay set's setting for a single clip (ADR-0025). It is changed on the Clips tab and on the Playlist tab.
 */
export function OutputPanel({
  client,
  view,
  clipping,
  playlist = null,
  tab,
  prv = null,
  runOnAir = true,
  groupId,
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
  /** The group whose imports the panel lists (#239). */
  groupId?: string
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

  const resend = (endAction: EndAction, frames: number) => {
    if (inPlaylist) return
    resendPlay(client, view, open, endAction, frames, set.frameNs)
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
          <b id="uEnd">{endLabel(end)}</b>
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
      <ImportQueue groupId={groupId} />
      <ExportQueue />
    </>
  )
}
