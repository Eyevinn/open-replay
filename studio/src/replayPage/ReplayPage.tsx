import { useEffect, useLayoutEffect, useRef } from 'react'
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
import { Viewer, type ViewerProps } from './Viewer'
import { QuickPanel, type QuickProps } from './QuickPanel'
import { SidePanel, type ClipsTabProps } from './ClipsTab'
import { OnAirPill } from './OnAirPill'
import { OutputPanel } from './OutputPanel'
import type { SideTab } from './clipsTabLogic'
import type { PlaylistCtl } from './usePlaylistCtl'
import { useData } from '../state/store'
import './replayPage.css'

/**
 * The replay page of a running group: the header and five empty panels, filling the window (#1).
 * Later issues fill the panels. Every style is under `.rp`, so Studio's global rules stay out and the page's stay in.
 */
export function ReplayPage({
  title,
  client,
  programUrl = null,
  angle = null,
  angles,
  quick,
  side,
  output,
  ...viewer
}: {
  title: string
  client: ReplayV3Client
  /** WHEP address of the program video (`programUrl` of the replay status), and the name of the camera on air. */
  programUrl?: string | null
  angle?: string | null
  /** The Angles row's cameras and the camera on program; without it the panel stays empty. */
  angles?: AnglesProps
  /** The Quick replay / clip panel and the Last clip card (#8); without it the panel stays empty. */
  quick?: QuickProps
  /** The right-hand panel's tabs and the Clips tab (#9); without it the panel stays empty. */
  side?: ClipsTabProps
  /** The Output panel's playlist (the open one and its run) and the right-hand tab showing (#11). */
  output?: { playlist: PlaylistCtl | null; tab: SideTab }
} & Partial<Pick<ViewerProps, 'clip' | 'playlist' | 'cued' | 'onAir' | 'marks' | 'clipping'>>) {
  const view = useReplayView(client)
  const { tally } = useData()
  const { connected } = view
  const { speed, setSpeed } = useSetSpeed(view.motion.live)
  const app = useRef<HTMLDivElement>(null)
  useFullWindow()
  useEffect(() => {
    document.body.classList.add('rp-lock')
    return () => document.body.classList.remove('rp-lock')
  }, [])
  useLayoutEffect(() => startFit(app.current!), [])

  return (
    <>
      <div className="rp" ref={app}>
        <header className="rp-head">
          <h1>{title}</h1>
          <span className="ch" />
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
          <a className="gear" href={href('settings')} title="Settings" aria-label="Settings">
            <Icon name="gear" size={17} />
          </a>
        </header>
        <main>
          <div className="a-top">
            <section className="rp-panel" id="prog">
              <Viewer client={client} view={view} programUrl={programUrl} angle={angle} onAir={tally} resumeSpeed={speed} setResumeSpeed={setSpeed} {...viewer} />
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
