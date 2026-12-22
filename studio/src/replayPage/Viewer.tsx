import { useRef, useState } from 'react'
import { HeadphoneMixer } from './HeadphoneMixer'
import { LevelMeter } from '../components/LevelMeter'
import { WhepVideo } from '../components/WhepVideo'
import { DB_MIN, loudest, type Level, type MeterFrame } from '../lib/meters/levels'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { diffMs, timecodeOf } from '../lib/replayV3/ns'
import type { Command, ReplayView } from '../lib/replayV3/types'
import type { AudioChannel } from '../model'
import { RpIcon, toast } from './overlays'
import { useOutputSettings } from './useOutputSettings'
import { positionOf } from './position'
import { usePageKeys } from './pageKeys'
import { useKeyTitle } from './useShortcuts'
import { Timeline } from './Timeline'
import { Transport, type TransportProps } from './Transport'
import type { MarksCtl } from './useMarks'
import type { ClippingCtl } from './useClipping'
import { angleText, clipTagText, liveTagText, type ClipInfo, type PlaylistInfo } from './viewerText'
import { dbToVolume, type ViewMode, loadMutedTracks, loadSoundPrefs, saveMutedTracks, trackGains, MAX_VOLUME_DB, MIN_VOLUME_DB, saveSound, saveVolumeDb } from './viewerPrefs'
import { activeIn, type ScreenId } from './viewScreens'
import './viewer.css'

/** The speed Play resumes at before the fader is touched. */
export const DEFAULT_RESUME_SPEED = 1

const noop = () => {}

/** A track's bar: its loudest channel, or nothing (an empty bar, without a hold line) when it is silent. */
const trackPeak = (level: Level | null) => {
  const top = loudest(level?.peak)
  return top === null || top < DB_MIN ? null : [top]
}

/** What PRV's picture shows (#41): its own view, camera name and set speed. Without it, PRV shows what PGM does. */
export interface PrvShow {
  view: ReplayView
  /** The name of the camera in preview. */
  angle: string | null
  resumeSpeed: number
  /** A clip is on PRV (clip player B), so its cue and play are a clip's. */
  onClip: boolean
  /** The clip on PRV (#42), for its `Editing · …` tag; × closes it. */
  clip?: ClipInfo | null
  onClose?: () => void
}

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
  /** PRV's own state for its picture's tag, timecode and angle text. */
  prv?: PrvShow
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
  /** The screens (`#viewer`) are hidden (#46); the timeline and transport stay. */
  hideScreens?: boolean
  /** Take (ADR-0019): swaps PGM and PRV. The button is under the two screens, and only while both are on view. */
  take?: { run: () => unknown; busy: boolean }
  /** The program level meters (ADR-0018): the latest level of PGM and PRV from the API's feed, and whether each is silent by design (not at 1x forward, where audio plays only). Left out: empty meters. */
  meters?: { frame: MeterFrame; muted: Record<ScreenId, boolean> }
  /** The audio channels of the camera on each screen (ADR-0022): their labels name the track bars (#271). */
  channels?: Partial<Record<ScreenId, AudioChannel[]>>
  /** How many audio tracks each screen's video carries apart (#272); 0 or left out: one mix, and no headphone mixer. */
  audioTracks?: Partial<Record<ScreenId, number>>
  /** A clip or playlist entry plays on PGM (#272): PGM then sounds as it goes out, without the headphone mutes. */
  clipOnPgm?: boolean
  /** What the timeline and transport follow: the active screen's player (#41). Without it they follow `client` and `view`. */
  driven?: { client: Pick<ReplayV3Client, 'send'>; view: ReplayView; resumeSpeed: number; setResumeSpeed: (factor: number) => void; marks?: MarksCtl; clipping?: ClippingCtl; clipSpeed?: number; spaceTo?: TransportProps['spaceTo']; strip?: TransportProps['strip'] }
}

/** The "Live / program" panel body: the two screens with their tags and level meters, full screen, and under them the sound controls. */
export function Viewer({ client, view, programUrl, previewUrl = null, mode = 'pgm', active: activeProp = 'pgm', onActivate = noop, angle, prv, clip: clipProp = null, playlist = null, cued = false, onAir = false, resumeSpeed = DEFAULT_RESUME_SPEED, setResumeSpeed = noop, marks, clipping, driven, hideScreens = false, meters, channels, take, audioTracks, clipOnPgm = false }: ViewerProps) {
  const keyTitle = useKeyTitle()
  const vid = useRef<HTMLDivElement>(null)
  const active = activeIn(mode, activeProp)
  const [prefs, setPrefs] = useState(loadSoundPrefs)
  const [mutedTracks, setMutedTracks] = useState(loadMutedTracks)
  const tracksOf = (id: ScreenId) => audioTracks?.[id] ?? 0
  // The mixer is one for both screens: its bars and names are those of the screen being heard.
  const mixerTracks = tracksOf(active)
  const trackName = (id: ScreenId, k: number) => channels?.[id]?.find((c) => c.index === k)?.label
  const asSent = (id: ScreenId) => id === 'pgm' && clipOnPgm
  const toggleTrack = (k: number) => {
    const next = mutedTracks.includes(k) ? mutedTracks.filter((t) => t !== k) : [...mutedTracks, k].sort((a, b) => a - b)
    saveMutedTracks(next)
    setMutedTracks(next)
  }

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
  // Esc closes the clip on the active screen only. Nothing happens, and Esc is not taken, without a clip there.
  usePageKeys({
    escape: () => {
      if (active === 'prv') {
        // PRV's clip is on clip player B (the driven client): leave it as PGM's is left, pause and uncue. Never PGM.
        if (prv?.onClip && prv.clip && prv.onClose) {
          prv.onClose()
          toast('Left the clip')
          return undefined
        }
        if (!prv?.onClip || prv.view.motion.cue === null) return false
        const send = (cmd: Command) => Promise.resolve(ctl.client.send(cmd)).catch((e: unknown) => toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))
        void send({ cmd: 'pause' }).then(() => send({ cmd: 'uncue' }))
        toast('Left the clip')
        return undefined
      }
      if (!clip) return false
      if (open && clipping) clipping.closeClip('esc')
      else {
        pause()
        toast('Left the clip')
      }
      return undefined
    },
  })

  // Each screen's own tag, timecode and angle text, from its own state.
  const shows: Record<ScreenId, { view: ReplayView; angle: string | null; resumeSpeed: number; clip: ClipInfo | null; playlist: PlaylistInfo | null; cued: boolean }> = {
    pgm: { view, angle, resumeSpeed, clip, playlist, cued: cuedNow },
    prv: prv
      ? { view: prv.view, angle: prv.angle, resumeSpeed: prv.resumeSpeed, clip: prv.clip ?? null, playlist: null, cued: prv.onClip && prv.view.motion.cue !== null }
      : { view, angle, resumeSpeed, clip, playlist, cued: cuedNow },
  }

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
  const screen = (id: ScreenId, shown: boolean) => {
    const pgm = id === 'pgm'
    const sh = shows[id]
    const { live, speed, cursor } = sh.view.motion
    const behindMs = sh.view.onAir.behindLiveEstimateMs ?? sh.view.onAir.behindLiveMs
    const tag = liveTagText({ live, speed, behindMs, clip: sh.clip !== null, cued: sh.cued })
    const clipText = clipTagText(sh.clip, sh.playlist)
    const shownSpeed = speed ? speed : sh.resumeSpeed
    return (
      <div
        className={`rp-vid${onAir ? ' air' : ''}${active === id ? ' act' : ''} s-${pgm ? 'pgm' : 'prv'}`}
        id={pgm ? 'vid' : 'vid2'}
        ref={pgm ? vid : undefined}
        style={shown ? undefined : { display: 'none' }}
        onPointerDown={(e) => {
          if (!(e.target as Element).closest('button')) onActivate(id)
        }}
      >
        <WhepVideo url={pgm ? programUrl : previewUrl} label={pgm ? 'Program' : 'Preview'} muted={!prefs.on || active !== id} shown={shown} volume={dbToVolume(prefs.volumeDb)} audioTracks={tracksOf(id)} gains={trackGains(tracksOf(id), mutedTracks, asSent(id))} />
        {shown && (
          <>
        <span className="rp-mon">{pgm ? 'PGM' : 'PRV'}</span>
        {tag !== null && (
          <span className={`rp-live${live === true ? '' : ' behind'}`} title={live === true ? '' : 'How far behind live'}>
            {tag}
          </span>
        )}
        {clipText && (
          <span className="rp-ctx">
            <span>{clipText}</span>
            {!sh.playlist && (
              <button type="button" title="Close the clip and stay on this frame (Esc)" aria-label="Close the clip" onClick={() => (pgm ? (open && clipping ? clipping.closeClip('x') : pause()) : prv?.onClose?.())}>
                ×
              </button>
            )}
          </span>
        )}
        <span className="rp-tc" title="Timecode">
          {cursor ? timecodeOf(cursor.frame, cursor.at) : '--:--:--:--'}
        </span>
        <span className="rp-angtxt">{angleText(sh.angle, shownSpeed)}</span>
        {pgm && (
          <button type="button" className="rp-fs" title="Full screen" aria-label="Full screen" onClick={fullscreen}>
            <RpIcon name="full" size={20} />
          </button>
        )}
          </>
        )}
      </div>
    )
  }

  // One screen's level meter, beside its picture: PRV's on the left of the row, PGM's on the right. In track mode (#271) it is one bar per
  // audio track, track k always in place k; otherwise one stereo meter.
  const meter = (id: ScreenId) => {
    const name = id === 'pgm' ? 'PGM' : 'PRV'
    const muted = meters?.muted[id] === true
    const tracks = meters?.frame.tracks?.[id]
    return (
      <div className={`rp-mtr rp-mtr-${id}`} data-meter={id}>
        <div className="mtr" data-screen={id}>
          <span className="mtr-name">{name}</span>
          <span className="mtr-muted" title={muted ? 'Audio plays only at 1x forward, so this meter is quiet by design' : undefined}>
            {muted ? 'muted' : ''}
          </span>
          {tracks ? (
            <div className="mtr-tracks">
              {tracks.map((level, k) => {
                const track = `A${k + 1}`
                const label = trackName(id, k)
                const title = label ? `${track}: ${label}` : track
                const off = tracksOf(id) > 0 && !asSent(id) && mutedTracks.includes(k)
                return <LevelMeter key={k} label={`${name} ${title} level`} title={title} peak={trackPeak(level)} off={off} />
              })}
            </div>
          ) : (
            <LevelMeter label={`${name} level`} peak={meters?.frame[id]?.peak} readout muted={muted} />
          )}
        </div>
      </div>
    )
  }

  return (
    <>
      {!hideScreens && (
        <div className={`rp-vctl${mode === 'both' ? ' both' : ''}`}>
          <div className="rp-ljud">
            <RpIcon name="vol" />
            <button type="button" role="switch" aria-checked={prefs.on} aria-label="Sound" className={`sw${prefs.on ? ' on' : ''}`} title="Sound on/off" onClick={toggleSound} />
          </div>
          <div className="rp-vol">
            {mixerTracks > 0 ? (
              <HeadphoneMixer
                tracks={Array.from({ length: mixerTracks }, (_, k) => {
                  const label = trackName(active, k)
                  return { name: label ? `A${k + 1} ${label}` : `A${k + 1}`, peak: trackPeak(meters?.frame.tracks?.[active]?.[k] ?? null), muted: mutedTracks.includes(k) }
                })}
                onToggle={toggleTrack}
              />
            ) : (
              <RpIcon name="hp" />
            )}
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
          {take && mode === 'both' && (
            <button type="button" className="rp-take" title={keyTitle('Take: swap PGM and PRV', 'take')} aria-label="Take" disabled={take.busy} onClick={() => void take.run()}>
              Take
            </button>
          )}
        </div>
      )}
      {!hideScreens && (
        <div className={`rp-viewer${mode === 'both' ? ' both' : ''}`} id="viewer" data-view={mode}>
          {/* A screen that is not shown keeps its video, so the connection is not rebuilt when it comes back. */}
          {mode !== 'pgm' && meter('prv')}
          {screen('prv', mode !== 'pgm')}
          {screen('pgm', mode !== 'prv')}
          {mode !== 'prv' && meter('pgm')}
        </div>
      )}
      <Timeline client={ctl.client} view={ctl.view} clip={clipWindow} marks={ctl.marks} clipping={ctl.clipping} screen={active} />
      <Transport client={ctl.client} view={ctl.view} resumeSpeed={ctl.resumeSpeed} setResumeSpeed={ctl.setResumeSpeed} marks={ctl.marks} clipping={ctl.clipping} screen={active} clipSpeed={driven?.clipSpeed} spaceTo={driven?.spaceTo} strip={driven?.strip} />
    </>
  )
}
