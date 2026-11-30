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
import { dbToVolume, type ViewMode, loadSoundPrefs, MAX_VOLUME_DB, MIN_VOLUME_DB, saveSound, saveVolumeDb } from './viewerPrefs'
import { activeIn, type ScreenId } from './viewScreens'
import './viewer.css'

/** The speed Play resumes at before the fader is touched. */
export const DEFAULT_RESUME_SPEED = 1

const noop = () => {}

export interface ViewerProps {
  client: Pick<ReplayV3Client, 'send'>
  view: ReplayView
  /** WHEP address of the program video; null shows a black picture. */
  programUrl: string | null
  /** WHEP address of the preview video (PRV); null shows a black picture. */
  previewUrl?: string | null
  /** Which screens show, and which is active (the page holds both). Alone, the viewer shows the program only. */
  mode?: ViewMode
  active?: ScreenId
  /** A pointer down on a screen (not on a button in it). */
  onActivate?: (screen: ScreenId) => void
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
  /** What the timeline and transport follow: the active screen's player (#41). Without it they follow `client` and `view`. */
  driven?: { client: Pick<ReplayV3Client, 'send'>; view: ReplayView; resumeSpeed: number; setResumeSpeed: (factor: number) => void; marks?: MarksCtl; clipping?: ClippingCtl }
}

/** The "Live / program" panel body: sound controls and meters, the program picture with its tags, and full screen. */
export function Viewer({ client, view, programUrl, previewUrl = null, mode = 'pgm', active: activeProp = 'pgm', onActivate = noop, angle, clip: clipProp = null, playlist = null, cued = false, onAir = false, resumeSpeed = DEFAULT_RESUME_SPEED, setResumeSpeed = noop, marks, clipping, driven }: ViewerProps) {
  const vid = useRef<HTMLDivElement>(null)
  const active = activeIn(mode, activeProp)
  const [prefs, setPrefs] = useState(loadSoundPrefs)
  const { live, speed, cursor } = view.motion
  const behindMs = view.onAir.behindLiveEstimateMs ?? view.onAir.behindLiveMs

  // A clip open in edit mode (#7) is the clip on the picture, unless the page names another.
  const open = clipping?.open ?? null
  const clip: ClipInfo | null = clipProp ?? (open ? { name: open.name, lengthMs: diffMs(open.outT, open.inT) } : null)
  // The timeline and transport follow the active screen (#41); the picture's own tags stay on `view`.
  const ctl = driven ?? { client, view, resumeSpeed, setResumeSpeed, marks, clipping }
  const driveOpen = ctl.clipping?.open ?? null
  const { start } = positionOf(ctl.view)
  const afterMs = Number(useOutputSettings(view.grid.outputFrameNs).ns / 1_000_000n)
  const clipWindow = driveOpen && start ? { inMs: diffMs(driveOpen.inT, start.t), outMs: diffMs(driveOpen.outT, start.t), endMs: diffMs(driveOpen.outT, start.t) + afterMs } : null
  const cuedNow = cued || (open !== null && view.motion.cue !== null)

  const pause = () => {
    void Promise.resolve(client.send({ cmd: 'pause' })).catch((e: unknown) => toast(`Could not pause: ${e instanceof Error ? e.message : String(e)}`))
  }
  // Esc: out of the clip or playlist, staying on the frame. Nothing happens, and Esc is not taken, without a clip.
  usePageKeys({
    escape: () => {
      if (!clip) return false
      if (active === 'prv') return undefined // PGM is on air: Esc never reaches it from PRV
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

  // One screen: the same picture and tags on both (what each plays is #41). Only the active one is heard.
  const screen = (id: ScreenId) => {
    const pgm = id === 'pgm'
    return (
      <div
        className={`rp-vid${onAir ? ' air' : ''}${active === id ? ' act' : ''}`}
        id={pgm ? 'vid' : 'vid2'}
        ref={pgm ? vid : undefined}
        onPointerDown={(e) => {
          if (!(e.target as Element).closest('button')) onActivate(id)
        }}
      >
        <WhepVideo url={pgm ? programUrl : previewUrl} label={pgm ? 'Program' : 'Preview'} muted={!prefs.on || active !== id} volume={dbToVolume(prefs.volumeDb)} />
        <span className="rp-mon">{pgm ? 'PGM' : 'PRV'}</span>
        {tag !== null && (
          <span className={`rp-live${live === true ? '' : ' behind'}`} title={live === true ? '' : 'How far behind live'}>
            {tag}
          </span>
        )}
        {clipText && (
          <span className="rp-ctx">
            <span>{clipText}</span>
            {!playlist && (
              <button type="button" title="Close the clip and stay on this frame (Esc)" aria-label="Close the clip" onClick={() => active === 'prv' || (open && clipping ? clipping.closeClip('x') : pause())}>
                ×
              </button>
            )}
          </span>
        )}
        <span className="rp-tc" title="Timecode">
          {cursor ? timecodeOf(cursor.frame, cursor.at) : '--:--:--:--'}
        </span>
        <span className="rp-angtxt">{angleText(angle, shownSpeed)}</span>
        {pgm && (
          <button type="button" className="rp-fs" title="Full screen" aria-label="Full screen" onClick={fullscreen}>
            <RpIcon name="full" size={20} />
          </button>
        )}
      </div>
    )
  }

  return (
    <>
      <div className={`rp-viewer${mode === 'both' ? ' both' : ''}`} id="viewer" data-view={mode}>
        <div className="rp-vleft">
          <div className="rp-mtr" data-source={active}>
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
        {mode !== 'pgm' && screen('prv')}
        {mode !== 'prv' && screen('pgm')}
      </div>
      <Timeline client={ctl.client} view={ctl.view} clip={clipWindow} marks={ctl.marks} clipping={ctl.clipping} />
      <Transport client={ctl.client} view={ctl.view} resumeSpeed={ctl.resumeSpeed} setResumeSpeed={ctl.setResumeSpeed} marks={ctl.marks} clipping={ctl.clipping} />
    </>
  )
}
