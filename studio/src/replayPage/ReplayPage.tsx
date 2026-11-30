import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Icon } from '../app/icons'
import { useFullWindow } from '../app/fullWindow'
import { href } from '../app/router'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { clippingFor, marksFor, useScreenPlayers } from './screens'
import { useClipping } from './useClipping'
import { useMarks } from './useMarks'
import type { Clip } from '../model'
import { diffMs } from '../lib/replayV3/ns'
import { startFit } from './layout'
import { gridFor, gridVars, PANELS, phoneAreas, speedColumnFor } from './panelsLogic'
import { usePanels } from './usePanels'
import { OverlayHost } from './overlays'
import { SpeedFader } from './SpeedFader'
import { Angles, type AnglesProps } from './Angles'
import { useViewScreens } from './viewScreens'
import { ViewSwitch } from './ViewSwitch'
import { Viewer, type ViewerProps } from './Viewer'
import { QuickPanel, type QuickProps } from './QuickPanel'
import { SidePanel, type ClipsTabProps, type PrvLoad } from './ClipsTab'
import { OnAirPill } from './OnAirPill'
import { OutputPanel } from './OutputPanel'
import type { SideTab } from './clipsTabLogic'
import type { PlaylistCtl } from './usePlaylistCtl'
import { useData } from '../state/store'
import type { Member } from '../model'
import { cueClip, startReplay, stopReplay, type ReplayStatus } from '../lib/replayApi'
import { ask, toast } from './overlays/overlayStore'
import './replayPage.css'
import { PanelStrip } from './PanelStrip'

/** What the header's Stop replay and Restart replay need (#38). `onStatus` hands the new status to the route. */
export interface ReplaySession {
  groupId: string
  /** The running replay's SRT address; null when the status has none (Restart is then disabled). */
  srtUri: string | null
  /** The name of the output the program goes to, for the Stop dialog. */
  outputName: string
  members: Member[]
  onStatus: (status: ReplayStatus) => void
}

/**
 * The replay page of a running group: the header and five empty panels, filling the window (#1).
 * Later issues fill the panels. Every style is under `.rp`, so Studio's global rules stay out and the page's stay in.
 */
export function ReplayPage({
  title,
  client,
  programUrl = null,
  previewUrl = null,
  angle = null,
  angles,
  quick,
  side,
  output,
  session,
  clientB = null,
  prvClip = false,
  prv,
  ...viewer
}: {
  title: string
  client: ReplayV3Client
  /** WHEP address of the program video (`programUrl` of the replay status), and the name of the camera on air. */
  programUrl?: string | null
  /** WHEP address of the preview video (`previewUrl` of the replay status). */
  previewUrl?: string | null
  angle?: string | null
  /** The Angles row's cameras and the camera on program; without it the panel stays empty. */
  angles?: AnglesProps
  /** The Quick replay / clip panel and the Last clip card (#8); without it the panel stays empty. */
  quick?: QuickProps
  /** The right-hand panel's tabs and the Clips tab (#9); without it the panel stays empty. */
  side?: ClipsTabProps
  /** The Output panel's playlist (the open one and its run) and the right-hand tab showing (#11). */
  output?: { playlist: PlaylistCtl | null; tab: SideTab }
  /** The running replay, for the header's Stop replay and Restart replay (#38); without it the header has neither. */
  session?: ReplaySession
  /** Clip player B's replay client, when the replay has it: PRV's player while a clip is on PRV (#41). */
  clientB?: ReplayV3Client | null
  /** A clip is on PRV (clip player B) from the start. A double-click on a clip in the Clips tab puts one there (#42). */
  prvClip?: boolean
  /**
   * PRV's own part of the page (#41): the group, the camera in preview (its stream id and its name for the picture),
   * and what happens when PRV saves a clip. Without it PRV has no Mark In / Out, no M and no camera name of its own.
   */
  prv?: { groupId: string; streamId: () => string | null; angle: string | null; onSaved?: (clip: Clip) => void }
} & Partial<Pick<ViewerProps, 'clip' | 'playlist' | 'cued' | 'onAir' | 'marks' | 'clipping'>>) {
  const { tally } = useData()
  const app = useRef<HTMLDivElement>(null)
  // Which panels show (#46): kept in this browser; the header's strip changes it.
  const { shown, toggle } = usePanels()
  const shownKey = PANELS.filter((p) => shown[p]).join()
  // Which screens show and which is active live here, so that the controls can follow the active screen (#41).
  const screens = useViewScreens()
  // Each screen has its own player; the transport, timeline, fader and keys follow the active one.
  // The clip on PRV (#42): put on clip player B by a double-click in the Clips tab. Clip player A and PGM are not touched.
  const [prvClipId, setPrvClipId] = useState<string | null>(null)
  const players = useScreenPlayers({ client, clientB, active: screens.active, prvClip: prvClip || prvClipId !== null })
  const { view, speed, setSpeed } = players.pgm
  const drive = players.active
  const { connected } = view
  // PRV's own Mark In / Out and marks go through PRV's client: on a camera that sends nothing, so nothing moves PGM.
  const prvStream = prv?.streamId ?? (() => null)
  const prvClipping = useClipping(prv?.groupId ?? '', players.prv.client, prvStream, { view: players.prv.view, onSaved: prv?.onSaved })
  // The clip is PRV's while PRV's own edit holds it. When it ends (×, Esc, leaving, deleted) PRV is back on its camera.
  useEffect(() => {
    if (prvClipId !== null && prvClipping.open === null) setPrvClipId(null)
  }, [prvClipId, prvClipping.open])
  const loadInPrv = async (clip: Clip) => {
    if (!prv) return void toast('PRV is not available here')
    try {
      await cueClip(clip.groupId, clip.id, { player: 'b', play: false }) // clip player B, held on its first frame, in preview
    } catch (e) {
      return void toast(`Could not load the clip in PRV: ${e instanceof Error ? e.message : String(e)}`)
    }
    prvClipping.adopt?.(clip)
    setPrvClipId(clip.id)
    // A hidden PRV stays hidden, and the active screen stays; otherwise PRV takes the controls.
    if (screens.mode === 'pgm') toast('Loaded in PRV (hidden: pick Both or PRV to see it)')
    else screens.activate('prv')
  }
  const prvLoad: PrvLoad = { load: loadInPrv, open: prvClipping.open, leave: prvClipping.leave }
  const prvMarks = useMarks(prv?.groupId ?? '', players.prv.client, players.prv.view)
  const onPrv = drive.screen === 'prv'
  const [call, setCall] = useState<'stopping' | 'restarting' | null>(null)
  useFullWindow()
  useEffect(() => {
    document.body.classList.add('rp-lock')
    return () => document.body.classList.remove('rp-lock')
  }, [])
  // Fit again when a panel appears or goes: the fit looks for its panels when it starts.
  useLayoutEffect(() => startFit(app.current!), [shownKey])

  // Both calls go to the Open Replay API, not to Strom, so they work while the page says Offline.
  const run = async (kind: 'stopping' | 'restarting', job: () => Promise<ReplayStatus>) => {
    if (!session) return
    setCall(kind)
    try {
      session.onStatus(await job())
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    } finally {
      setCall(null)
    }
  }
  const stop = () =>
    session &&
    ask(
      { title: 'Stop the replay?', text: `The program output to ${session.outputName} stops.`, ok: 'Stop replay', danger: true },
      () => void run('stopping', () => stopReplay(session.groupId)),
    )
  const restart = () =>
    session &&
    ask(
      { title: 'Restart the replay?', text: 'The program output stops for about 10 seconds.', ok: 'Restart replay' },
      () => void run('restarting', () => startReplay(session.groupId, title, session.srtUri ?? '', session.members)),
    )

  // Beside the screens, or (screens hidden) a column of its own at the page's full height (#46).
  const speedPanel = (
    <section className={`rp-panel speed ${shown.screens ? 'a-speed' : 'a-spd'}`}>
      <span className="lbl">Speed</span>
      <SpeedFader key={drive.screen} client={drive.client} view={drive.view} speed={drive.speed} setSpeed={drive.setSpeed} />
    </section>
  )

  return (
    <>
      <div className="rp" ref={app}>
        <header className="rp-head">
          <h1>{title}</h1>
          <ViewSwitch mode={screens.mode} onChange={screens.setMode} onActivate={screens.activate} />
          <PanelStrip shown={shown} toggle={toggle} />
          <span className="sp" />
          {connected ? (
            <span className="rp-pill ok">
              <i />
              Connected
            </span>
          ) : (
            <span className="rp-pill">
              <i />
              Offline
            </span>
          )}
          <OnAirPill on={tally} id="tally" />
          {session && (
            <>
              <button
                type="button"
                className="rp-hbtn"
                disabled={call !== null || !session.srtUri}
                title={session.srtUri ? undefined : 'This replay has no output address, so it cannot be restarted from here.'}
                onClick={restart}
              >
                {call === 'restarting' ? 'Restarting…' : 'Restart replay'}
              </button>
              <button type="button" className="rp-hbtn" disabled={call !== null} onClick={stop}>
                {call === 'stopping' ? 'Stopping…' : 'Stop replay'}
              </button>
            </>
          )}
          <a className="gear" href={href('settings')} title="Settings" aria-label="Settings">
            <Icon name="gear" size={17} />
          </a>
        </header>
        <main style={{ ...gridVars(gridFor(shown, speedColumnFor(shown))), '--rp-phone-areas': phoneAreas(shown) } as CSSProperties}>
          <div className={`a-top${shown.screens && shown.speed ? '' : ' no-speed'}`}>
            <section className="rp-panel" id="prog">
              <Viewer hideScreens={!shown.screens} client={client} view={view} prv={prv ? { view: players.prv.view, angle: prv.angle, resumeSpeed: players.prv.speed, onClip: !players.prv.inert, clip: prvClipping.open ? { name: prvClipping.open.name, lengthMs: diffMs(prvClipping.open.outT, prvClipping.open.inT) } : null, onClose: () => prvClipping.closeClip('x') } : undefined} programUrl={programUrl} previewUrl={previewUrl} mode={screens.mode} active={screens.active} onActivate={screens.activate} angle={angle} onAir={tally} resumeSpeed={speed} setResumeSpeed={setSpeed} {...viewer} driven={{ client: drive.client, view: drive.view, resumeSpeed: drive.speed, setResumeSpeed: drive.setSpeed, marks: marksFor(drive, viewer.marks, prv ? prvMarks : undefined), clipping: clippingFor(drive, viewer.clipping, prv ? prvClipping : undefined) }} />
            </section>
            {shown.screens && shown.speed && speedPanel}
          </div>
          {speedColumnFor(shown) && speedPanel}
          {shown.clip && (
            <section className="rp-panel a-snab">
              {quick && <QuickPanel {...quick} client={drive.client} view={drive.view} speed={drive.speed} setSpeed={drive.setSpeed} drive={drive} streamId={onPrv && prv ? prv.streamId : quick.streamId} clipping={quick.clipping} />}
            </section>
          )}
          {shown.cameras && (
            <section className="rp-panel a-ang">
              {angles && <Angles {...angles} screen={drive.screen} fill={screens.mode === 'both'} />}
            </section>
          )}
          {shown.library && (
            <section className="rp-panel a-pl">
              {side && viewer.clipping && <SidePanel client={client} clipping={viewer.clipping} speed={speed} setSpeed={setSpeed} prv={prvLoad} mode={screens.mode} {...side} />}
            </section>
          )}
          {shown.output && (
            <section className="rp-panel a-ut">
              <OutputPanel client={client} view={view} clipping={viewer.clipping ?? { open: null }} playlist={output?.playlist ?? null} tab={output?.tab ?? 'clips'} tally={tally} />
            </section>
          )}
        </main>
      </div>
      <OverlayHost />
    </>
  )
}
