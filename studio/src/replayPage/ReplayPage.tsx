import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../app/icons'
import { useFullWindow } from '../app/fullWindow'
import { href } from '../app/router'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { useReplayView } from '../lib/replayV3/useReplayV3'
import { startFit } from './layout'
import { OverlayHost } from './overlays'
import { SpeedFader } from './SpeedFader'
import { useSetSpeed } from './speedState'
import { Angles, type AnglesProps } from './Angles'
import { useViewScreens } from './viewScreens'
import { ViewSwitch } from './ViewSwitch'
import { Viewer, type ViewerProps } from './Viewer'
import { QuickPanel, type QuickProps } from './QuickPanel'
import { SidePanel, type ClipsTabProps } from './ClipsTab'
import { OnAirPill } from './OnAirPill'
import { OutputPanel } from './OutputPanel'
import type { SideTab } from './clipsTabLogic'
import type { PlaylistCtl } from './usePlaylistCtl'
import { useData } from '../state/store'
import type { Member } from '../model'
import { startReplay, stopReplay, type ReplayStatus } from '../lib/replayApi'
import { ask, toast } from './overlays/overlayStore'
import './replayPage.css'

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
} & Partial<Pick<ViewerProps, 'clip' | 'playlist' | 'cued' | 'onAir' | 'marks' | 'clipping'>>) {
  const view = useReplayView(client)
  const { tally } = useData()
  const { connected } = view
  const { speed, setSpeed } = useSetSpeed(view.motion.live)
  const app = useRef<HTMLDivElement>(null)
  // Which screens show and which is active live here, so that the controls can follow the active screen (#41).
  const screens = useViewScreens()
  const [call, setCall] = useState<'stopping' | 'restarting' | null>(null)
  useFullWindow()
  useEffect(() => {
    document.body.classList.add('rp-lock')
    return () => document.body.classList.remove('rp-lock')
  }, [])
  useLayoutEffect(() => startFit(app.current!), [])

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

  return (
    <>
      <div className="rp" ref={app}>
        <header className="rp-head">
          <h1>{title}</h1>
          <span className="ch" />
          <span className="sp" />
          <ViewSwitch mode={screens.mode} onChange={screens.setMode} />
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
        <main>
          <div className="a-top">
            <section className="rp-panel" id="prog">
              <Viewer client={client} view={view} programUrl={programUrl} previewUrl={previewUrl} mode={screens.mode} active={screens.active} onActivate={screens.activate} angle={angle} onAir={tally} resumeSpeed={speed} setResumeSpeed={setSpeed} {...viewer} />
            </section>
            <section className="rp-panel a-speed speed">
              <span className="lbl">Speed</span>
              <SpeedFader client={client} view={view} speed={speed} setSpeed={setSpeed} />
            </section>
          </div>
          <section className="rp-panel a-snab">
            {quick && <QuickPanel client={client} view={view} speed={speed} setSpeed={setSpeed} {...quick} />}
          </section>
          <section className="rp-panel a-ang">
            {angles && <Angles {...angles} />}
          </section>
          <section className="rp-panel a-pl">
            {side && viewer.clipping && <SidePanel client={client} clipping={viewer.clipping} speed={speed} setSpeed={setSpeed} {...side} />}
          </section>
          <section className="rp-panel a-ut">
            <OutputPanel client={client} view={view} clipping={viewer.clipping ?? { open: null }} playlist={output?.playlist ?? null} tab={output?.tab ?? 'clips'} tally={tally} />
          </section>
        </main>
      </div>
      <OverlayHost />
    </>
  )
}
