import { useRef, useState } from 'react'
import { WhepVideo } from '../components/WhepVideo'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { diffMs, timecodeOf } from '../lib/replayV3/ns'
import type { ReplayView } from '../lib/replayV3/types'
import { RpIcon, toast } from './overlays'
import { useOutputSettings } from './useOutputSettings'
import { positionOf } from './position'
import { usePageKeys } from './pageKeys'
import { Timeline } from './Timeline'
import { Transport } from './Transport'
import type { MarksCtl } from './useMarks'
import type { ClippingCtl } from './useClipping'
import { angleText, clipTagText, liveTagText, type ClipInfo, type PlaylistInfo } from './viewerText'
import { dbToVolume, loadSoundPrefs, MAX_VOLUME_DB, MIN_VOLUME_DB, saveSound, saveVolumeDb } from './viewerPrefs'
import './viewer.css'

/** The speed Play resumes at before the fader is touched. */
export const DEFAULT_RESUME_SPEED = 1

const noop = () => {}

export interface ViewerProps {
  client: Pick<ReplayV3Client, 'send'>
  view: ReplayView
  /** WHEP address of the program video; null shows a black picture. */
  programUrl: string | null
  /** The name of the camera on air. */
  angle: string | null
  /** The clip on the picture (#7, #8) and the playlist entry it is (#10): none until those exist. */
  clip?: ClipInfo | null
  playlist?: PlaylistInfo | null
  /** A clip is cued and waiting (#11). */
  cued?: boolean
  /** The director has the replay on air (#11): a red frame on the picture. */
  onAir?: boolean
  /** The fader's set speed: where Play resumes, shown while paused (#5). */
  resumeSpeed?: number
  /** Moves the fader's cap at once; the page owns the value. */
  setResumeSpeed?: (factor: number) => void
  /** The group's marks (#7). */
  marks?: MarksCtl
  /** Mark In, Mark Out and the clips (#7). */
  clipping?: ClippingCtl
}

/** The "Live / program" panel body: sound controls and meters, the program picture with its tags, and full screen. */
export function Viewer({ client, view, programUrl, angle, clip: clipProp = null, playlist = null, cued = false, onAir = false, resumeSpeed = DEFAULT_RESUME_SPEED, setResumeSpeed = noop, marks, clipping }: ViewerProps) {
  const vid = useRef<HTMLDivElement>(null)
  const [prefs, setPrefs] = useState(loadSoundPrefs)
  const { live, speed, cursor } = view.motion
  const behindMs = view.onAir.behindLiveEstimateMs ?? view.onAir.behindLiveMs

  // A clip open in edit mode (#7) is the clip on the picture, unless the page names another.
  const open = clipping?.open ?? null
  const clip: ClipInfo | null = clipProp ?? (open ? { name: open.name, lengthMs: diffMs(open.outT, open.inT) } : null)
  const { start } = positionOf(view)
  const afterMs = Number(useOutputSettings(view.grid.outputFrameNs).ns / 1_000_000n)
  const clipWindow = open && start ? { inMs: diffMs(open.inT, start.t), outMs: diffMs(open.outT, start.t), endMs: diffMs(open.outT, start.t) + afterMs } : null
  const cuedNow = cued || (open !== null && view.motion.cue !== null)

  const pause = () => {
    void Promise.resolve(client.send({ cmd: 'pause' })).catch((e: unknown) => toast(`Could not pause: ${e instanceof Error ? e.message : String(e)}`))
  }
  // Esc: out of the clip or playlist, staying on the frame. Nothing happens, and Esc is not taken, without a clip.
  usePageKeys({
    escape: () => {
      if (!clip) return false
      if (open && clipping) clipping.closeClip('esc')
      else {
        pause()
        toast('Left the clip')
      }
      return undefined
    },
  })

  const tag = liveTagText({ live, speed, behindMs, clip: clip !== null, cued: cuedNow })
  const clipText = clipTagText(clip, playlist)
  const shownSpeed = speed ? speed : resumeSpeed

  const toggleSound = () => {
    const on = !prefs.on
    saveSound(on)
    setPrefs({ ...prefs, on })
  }
  const setVolume = (db: number) => {
    saveVolumeDb(db)
    setPrefs({ ...prefs, volumeDb: db })
  }
  const fullscreen = () => {
    try {
      const r = document.fullscreenElement ? document.exitFullscreen() : vid.current?.requestFullscreen?.()
      void Promise.resolve(r).catch(() => {}) // refused (not allowed, or no support): nothing to tell
    } catch {
      // refused synchronously: same
    }
  }

  return (
    <>
      <div className="rp-viewer" id="viewer">
        <div className="rp-vleft">
          <div className="rp-mtr">
            <div className="bars">
              <div>
                <span>L</span>
                <i>
                  <b data-meter="L" style={{ height: 0 }} />
                </i>
              </div>
              <div>
                <span>R</span>
                <i>
                  <b data-meter="R" style={{ height: 0 }} />
                </i>
              </div>
            </div>
            <div className="scale">
              {[0, -6, -12, -18, -24, -30, -36, -40].map((n) => (
                <span key={n}>{n}</span>
              ))}
            </div>
          </div>
          <div className="rp-ljud">
            <RpIcon name="vol" />
            <button type="button" role="switch" aria-checked={prefs.on} aria-label="Sound" className={`sw${prefs.on ? ' on' : ''}`} title="Sound on/off" onClick={toggleSound} />
          </div>
          <div className="rp-vol">
            <RpIcon name="hp" />
            <input
              type="range"
              aria-label="Headphone volume"
              min={MIN_VOLUME_DB}
              max={MAX_VOLUME_DB}
              step={1}
              value={prefs.volumeDb}
              title={`Headphones ${prefs.volumeDb} dB`}
              onChange={(e) => setVolume(Number(e.target.value))}
            />
          </div>
        </div>
        <div className={`rp-vid${onAir ? ' air' : ''}`} id="vid" ref={vid}>
          <WhepVideo url={programUrl} label="Program" muted={!prefs.on} volume={dbToVolume(prefs.volumeDb)} />
          {tag !== null && (
            <span className={`rp-live${live === true ? '' : ' behind'}`} title={live === true ? '' : 'How far behind live'}>
              {tag}
            </span>
          )}
          {clipText && (
            <span className="rp-ctx">
              <span>{clipText}</span>
              {!playlist && (
                <button type="button" title="Close the clip and stay on this frame (Esc)" aria-label="Close the clip" onClick={() => (open && clipping ? clipping.closeClip('x') : pause())}>
                  ×
                </button>
              )}
            </span>
          )}
          <span className="rp-tc" title="Timecode">
            {cursor ? timecodeOf(cursor.frame, cursor.at) : '--:--:--:--'}
          </span>
          <span className="rp-angtxt">{angleText(angle, shownSpeed)}</span>
          <button type="button" className="rp-fs" title="Full screen" aria-label="Full screen" onClick={fullscreen}>
            <RpIcon name="full" size={20} />
          </button>
        </div>
      </div>
      <Timeline client={client} view={view} clip={clipWindow} marks={marks} clipping={clipping} />
      <Transport client={client} view={view} resumeSpeed={resumeSpeed} setResumeSpeed={setResumeSpeed} marks={marks} clipping={clipping} />
    </>
  )
}
