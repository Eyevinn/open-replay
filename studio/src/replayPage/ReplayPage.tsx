import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Icon } from '../app/icons'
import { href } from '../app/router'
import { signInAgain } from '../lib/api'
import { useSignedOut } from '../lib/signedOut'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { clippingFor, marksFor, useScreenPlayers } from './screens'
import type { SharedSpeeds } from './speedState'
import { useClipping, type SharedIn } from './useClipping'
import { useMarks } from './useMarks'
import type { Clip } from '../model'
import { diffMs } from '../lib/replayV3/ns'
import { startFit, startSoloFit } from './layout'
import { gridFor, gridVars, onlyShown, PANELS, phoneAreas, popupName, POPUP_SIZE, segmentOf, speedColumnFor, type PanelId } from './panelsLogic'
import { usePanels } from './usePanels'
import { useSplit } from './useSplit'
import { SplitHandle } from './SplitHandle'
import { OverlayHost } from './overlays'
import { SpeedFader } from './SpeedFader'
import { Angles, type AnglesProps } from './Angles'
import { useShortcuts } from './useShortcuts'
import { DskButtons, type DskProps } from './DskButtons'
import { useOutputSettings } from './useOutputSettings'
import { useViewScreens, type ViewScreens } from './viewScreens'
import { ViewSwitch } from './ViewSwitch'
import { Viewer, type ViewerProps } from './Viewer'
import { QuickPanel, type QuickProps } from './QuickPanel'
import { SidePanel, type ClipsTabProps, type PrvLoad } from './ClipsTab'
import { OutputPanel } from './OutputPanel'
import type { SideTab } from './clipsTabLogic'
import type { PlaylistCtl } from './usePlaylistCtl'
import { actions, useData } from '../state/store'
import { stickyFor } from './stickyLogic'
import { useWentLive } from './useWentLive'
import { clearClip, cueClip, stopReplay, type ReplayStatus } from '../lib/replayApi'
import { effectiveSpeed } from './playlistTabLogic'
import type { SharedClip } from '../lib/replayShared/state'
import { clipOnPlayer, clipRun, pickRun, savedSpeed, type ClipRun } from './clipsTabLogic'
import { StartRefused, problemLines, startReplay } from '../lib/replaySetsApi'
import type { MeterFrame } from '../lib/meters/levels'
import { ask, toast } from './overlays/overlayStore'
import './replayPage.css'
import { PANEL_LABEL, PanelStrip } from './PanelStrip'
import { ScreenPick } from './ScreenPick'

/** What the header's Stop replay and Restart replay need (#38). `onStatus` hands the new status to the route. */
export interface ReplaySession {
  groupId: string
  /** The running replay's SRT address; null when the status has none (Restart is then disabled). */
  srtUri: string | null
  /** The name of the output the program goes to, for the Stop dialog. */
  outputName: string
  onStatus: (status: ReplayStatus) => void
}

/**
 * The replay page of a running group: the header and five empty panels, filling the window (#1).
 * Later issues fill the panels. Every style is under `.rp`, so Studio's global rules stay out and the page's stay in.
 */
/** Audio plays only at 1x forward (ADR-0018): at any other known speed a program is silent by design. An unknown speed says nothing. */
const isMuted = (speed: number | null) => speed !== null && speed !== 1

export function ReplayPage({
  title,
  client,
  programUrl = null,
  previewUrl = null,
  audioTracks,
  angle = null,
  angles,
  prvAngles,
  quick,
  side,
  output,
  session,
  clientB = null,
  prvPlayerId = 'a',
  pgmPlayerId = null,
  programClient,
  prvClient,
  prvClip = false,
  prvCamera = false,
  prvCanLoad = true,
  screens: screensProp,
  prv,
  panel,
  meterFrame,
  take,
  speeds,
  sharedClips,
  graphics,
  ...viewer
}: {
  title: string
  client: ReplayV3Client
  /** WHEP address of the program video (`programUrl` of the replay status), and the name of the camera on air. */
  programUrl?: string | null
  /** How many audio tracks each screen's video carries apart (#272), from the replay status. */
  audioTracks?: ViewerProps['audioTracks']
  /** WHEP address of PRV's video: the program of the PRV flow. */
  previewUrl?: string | null
  angle?: string | null
  /** The Angles row's cameras and the camera on program; without it the panel stays empty. With PRV selected the row shows `prvAngles`: PRV's own flow (ADR-0013). */
  angles?: AnglesProps
  prvAngles?: AnglesProps
  /** The Quick replay / clip panel and the Last clip card (#8); without it the panel stays empty. */
  quick?: QuickProps
  /** The right-hand panel's tabs and the Clips tab (#9); without it the panel stays empty. */
  side?: ClipsTabProps
  /** The Output panel's playlist (the open one and its run) and the right-hand tab showing (#11). */
  output?: { playlist: PlaylistCtl | null; tab: SideTab }
  /** The running replay, for the header's Stop replay and Restart replay (#38); without it the header has neither. */
  session?: ReplaySession
  /** The replay client of the clip player a clip is cued on in PRV's flow (ADR-0013): the one on PRV's program already, else A. */
  clientB?: ReplayV3Client | null
  /** Which clip player `clientB` is: the flow's one, `a`. */
  prvPlayerId?: 'a'
  /** The clip on each screen as the replay says (ADR-0025): null for a screen on a camera. Left out while the shared socket is down, when the page works it out. */
  sharedClips?: Record<'pgm' | 'prv', SharedClip | null>
  /** The clip player PGM cues and plays clips on (the one on PGM's program, else A). Null on a replay without clip players: PGM then cues on the cameras. */
  pgmPlayerId?: 'a' | null
  /** The player that feeds PGM now, when that is not the cameras' (`client`): clip player A or B on PGM's program. */
  programClient?: ReplayV3Client
  /** The player that feeds PRV now: its own flow's cameras, or one of its clip players. Null without a PRV flow (the page then has no PRV controls of its own). */
  prvClient?: ReplayV3Client | null
  /** A clip is on PRV from the start. A double-click on a clip in the Clips tab puts one there (#42). */
  prvClip?: boolean
  /** PRV shows one of its cameras, not a clip: its controls drive PRV's cameras, which hold no clip. */
  prvCamera?: boolean
  /** PRV can be given a clip: false when its flow has no clip player. */
  prvCanLoad?: boolean
  /** The view mode and the selected screen, when the parent needs them too (the playlist's run follows the selected screen). Left out: the page holds them. */
  screens?: ViewScreens
  /**
   * PRV's own part of the page (#41): the group (the library's), the group id that addresses PRV's flow in the API, the camera on
   * PRV (its stream id and its name for the picture), and what happens when PRV saves a clip. Without it PRV has no Mark In / Out, no M
   * and no camera name of its own.
   */
  prv?: { groupId: string; flowGroupId?: string; streamId: () => string | null; angle: string | null; onSaved?: (clip: Clip) => void; sharedIn?: SharedIn }
  /** A popped-out window (#47): only this panel, under a small header with its panel name and a PRV / PGM switch. No rail, no zoom, nothing saved. */
  panel?: PanelId
  /**
   * Take (ADR-0019): swap PGM and PRV. `run` calls the API and reads the status again, `busy` while it does, `onAir` is the group on air:
   * when it changes the screens show the other groups, and what the page remembers per screen (the clip held on each) goes with them.
   * Without it there is no Take button and no T key (the replay has no PRV).
   */
  take?: { run: () => unknown; busy: boolean; onAir: 'a' | 'b' }
  /** The set speeds the replay shares (ADR-0025). A popped-out window does not use them; left out, the page keeps its own. */
  speeds?: SharedSpeeds
  /** The replay's graphic layers (DSK 1 and 2). Nothing is shown for a layer with no graphic. Not in a popped-out window. */
  graphics?: DskProps
} & Partial<Pick<ViewerProps, 'clip' | 'playlist' | 'cued' | 'onAir' | 'marks' | 'clipping'>> & { meterFrame?: MeterFrame }) {
  const { tally, clips: allClips, store } = useData()
  // The API refused the last request for lack of a sign-in (#325). The replay connection to Strom can stay up through that, so it says nothing here.
  const signedOut = useSignedOut()
  const app = useRef<HTMLDivElement>(null)
  // Which panels show (#46): kept in this browser; the header's strip changes it.
  const stored = usePanels()
  const { toggle, marksOn, toggleMarks, hideMenu, toggleHideMenu } = stored
  // A popped-out window shows its one panel, whatever the browser has saved for the main page.
  const shown = panel ? onlyShown(panel) : stored.shown
  const shownKey = PANELS.filter((p) => shown[p]).join()
  // Which screens show and which is active live here, so that the controls can follow the active screen (#41).
  const ownScreens = useViewScreens({ popped: panel !== undefined })
  const screens = screensProp ?? ownScreens
  // The split between the left and the right side (#151); measured again when the panels or the view mode change.
  const split = useSplit(app, { popped: panel !== undefined, shown, speedColumn: speedColumnFor(shown), deps: [shownKey, screens.mode] })
  // The upper / lower splits (#257), one on each side. Dragging the left one holds the right one where it is.
  const rightSplit = useSplit(app, { side: 'right', popped: panel !== undefined, shown, deps: [shownKey, screens.mode, split.share] })
  const leftSplit = useSplit(app, { side: 'left', popped: panel !== undefined, shown, deps: [shownKey, screens.mode, split.share, rightSplit.share], other: rightSplit })
  // Each screen has its own player; the transport, timeline, fader and keys follow the active one.
  // The clip on PRV (#42): put on clip player B by a double-click in the Clips tab. Clip player A and PGM are not touched.
  const [prvClipId, setPrvClipId] = useState<string | null>(null)
  // The clip on PRV came from the playlist's Cue button: a camera click then shows that camera live and lets the playlist go.
  const [prvFromPlaylist, setPrvFromPlaylist] = useState(false)
  // The clip put on PGM's clip player (Cue or Play with PGM selected) while that player is on program (#57): a camera click saves its camera and
  // leaves the picture alone, since a player on program is never cued again (ADR-0002).
  const [pgmClipId, setPgmClipId] = useState<string | null>(null)
  // The clip on PGM's player came from the playlist's Cue button: a camera click shows that camera live and lets the playlist go.
  // #194: with only PRV on view, a Cue goes to PGM, and the first Space after it rolls that clip on PGM (then Space follows the selected screen again).
  // Dropped by that Space, a later Cue, Play or load in PRV, the view leaving PRV-only, and the clip leaving PGM's player.
  const [spaceRoll, setSpaceRoll] = useState<{ clipId: string; speed: number } | null>(null)
  const [pgmFromPlaylist, setPgmFromPlaylist] = useState(false)
  // A clip loaded in PRV by a double-click makes its clip player PRV's player at once, before the status says that player is on PRV's program.
  // The key T takes. Not while a Take is running: a second one would swap them back.
  // Only where the Take button is: both screens on view, in the main window. Not on key repeat (a held key would swap back), nor in a popped-out panel.
  // Show PRV and Show PGM do what a click on the toggle does (the shake of the only screen is left out). Not in a popped-out panel.
  const toggleScreen = (s: 'prv' | 'pgm') => {
    const shows = screens.mode === 'both' || screens.mode === s
    if (!shows) {
      screens.setMode('both')
      screens.activate(s)
    } else if (screens.mode === 'both') screens.setMode(s === 'prv' ? 'pgm' : 'prv')
  }
  useShortcuts(
    panel
      ? {}
      : {
          ...(take && screens.mode === 'both' ? { take: (e: KeyboardEvent) => (take.busy || e.repeat ? undefined : void take.run()) } : {}),
          showPrv: () => toggleScreen('prv'),
          showPgm: () => toggleScreen('pgm'),
        },
  )
  // After a Take the clip held on each screen's clip player is the other screen's: the page's own notes of them go with the groups. The clip PRV's
  // own edit held went to PGM, so that edit is dropped (nothing is sent: the player it was on is PGM's now); the clip that came from PGM is PRV's
  // cued clip now, so it is adopted into PRV's edit, which keeps the id from being forgotten below.
  // (`prvClipping` is declared further down; the effect runs after render, when it exists.)
  const lastOnAir = useRef(take?.onAir)
  const swapNotes = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (!take || lastOnAir.current === take.onAir) return
    lastOnAir.current = take.onAir
    swapNotes.current()
  }, [take?.onAir]) // eslint-disable-line react-hooks/exhaustive-deps
  const prvPlayer = prvClipId !== null ? clientB : prvClient !== undefined ? prvClient : prvClip ? clientB : null
  const players = useScreenPlayers({ client: programClient ?? client, prvClient: prvPlayer, active: screens.active, onAir: take?.onAir, stripClient: client, speeds: panel === undefined ? speeds : undefined })
  const { view, speed, setSpeed } = players.pgm
  const outputSettings = useOutputSettings(view.grid.outputFrameNs)
  const endAction = outputSettings.endAction
  const secondsAfter = Math.min(10, outputSettings.seconds) // what a single clip runs past its Out (the Output panel's setting); the API takes up to 10 s
  const drive = players.active
  // The strip follows the active screen on the backend: setting the active screen (shared by every window, ADR-0025) moves it, and so does a Take.
  const { connected } = view
  // PRV's own Mark In / Out and marks go through PRV's client: on a camera that sends nothing, so nothing moves PGM.
  const prvStream = prv?.streamId ?? (() => null)
  const prvClipping = useClipping(prv?.groupId ?? '', players.prv.client, prvStream, { view: players.prv.view, onSaved: prv?.onSaved, sharedIn: prv?.sharedIn })
  // The clip is PRV's while PRV's own edit holds it. When it ends (×, Esc, leaving, deleted) PRV is back on its camera.
  useEffect(() => {
    if (prvClipId !== null && prvClipping.open === null) setPrvClipId(null)
  }, [prvClipId, prvClipping.open])
  swapNotes.current = () => {
    const pgmHeld = pgmClipId
    prvClipping.forget?.()
    setPgmClipId(prvClipId)
    const moved = pgmHeld ? allClips.find((c) => c.id === pgmHeld) : undefined
    if (moved) prvClipping.adopt?.(moved)
    setPrvClipId(moved ? pgmHeld : null)
  }
  const loadInPrv = async (clip: Clip, o: { play?: boolean; speed?: number; fromPlaylist?: boolean } = {}) => {
    setSpaceRoll(null)
    if (!prv) return void toast('PRV is not available here')
    if (!prvCanLoad) return void toast('PRV has no clip player to load a clip on.')
    try {
      // PRV's own flow (ADR-0013): the clip is cued on its clip player and cut to PRV's program, held on its first frame (or playing). PGM is not touched.
      await cueClip(prv.flowGroupId ?? clip.groupId, clip.id, { player: prvPlayerId, play: o.play ?? false, speed: o.speed, program: true, secondsAfter })
    } catch (e) {
      return void toast(`Could not load the clip in PRV: ${e instanceof Error ? e.message : String(e)}`)
    }
    prvClipping.adopt?.(clip)
    setPrvClipId(clip.id)
    setPrvFromPlaylist(o.fromPlaylist === true)
    // A hidden PRV stays hidden, and the active screen stays; otherwise PRV takes the controls.
    if (screens.mode === 'pgm') toast('Loaded in PRV (hidden: pick Both or PRV to see it)')
    else screens.activate('prv')
  }
  const prvLoad: PrvLoad = { load: loadInPrv, open: prvClipping.open, leave: prvClipping.leave }
  // Cue goes where the operator is working, and always on a clip player, never on the cameras' group (that froze the tiles). With PRV
  // selected the clip is held on its first frame on PRV's own flow. With PGM selected it is held on its first
  // frame on PGM's player, which is cut to program; PRV is not touched. A replay without clip players has no player to cue on, so it is cued
  // on the cameras as before.
  const cueHere = async (clip: Clip, o: { fromPlaylist?: boolean } = {}) => {
    setSpaceRoll(null)
    const prvOnly = screens.mode === 'prv' && !!pgmPlayerId // PRV alone on view: Cue goes on air on PGM, as Play does (#194)
    if (!prvOnly && screens.active === 'prv' && prv && clientB) {
      if (!prvCanLoad) return void toast('PRV has no clip player to cue on.')
      await loadInPrv(clip, { fromPlaylist: o.fromPlaylist })
      return void toast(`Cued ${clip.name} in PRV. Space rolls it.`)
    }
    if (pgmPlayerId) {
      try {
        await cueClip(clip.groupId, clip.id, { player: pgmPlayerId, play: false, program: true, secondsAfter })
      } catch (e) {
        return void toast(`Could not cue the clip: ${e instanceof Error ? e.message : String(e)}`)
      }
      setPgmClipId(clip.id)
      setPgmFromPlaylist(o.fromPlaylist === true)
      if (prvOnly) setSpaceRoll({ clipId: clip.id, speed: savedSpeed(clip) })
      return void toast(prvOnly ? `Cued ${clip.name} on PGM (on air). Space rolls it.` : `Cued ${clip.name} on PGM. Space rolls it.`)
    }
    await viewer.clipping?.openClip(clip)
    toast(`Cued ${clip.name}. Space rolls it.`)
  }
  // A clip's Play button plays on the selected screen's own flow when both screens are on view (ADR-0013): PRV's clip player with PRV selected, PGM's,
  // cut to program, with PGM selected. With PRV alone on view it plays on PGM (on air, not shown), with a notice. The other screen is not touched. It never goes through the cameras' group (that made every tile play its angle of the clip).
  // Returns false on a replay without clip players, where the Clips tab plays through the cameras as before.
  const playHere = async (clip: Clip): Promise<boolean> => {
    setSpaceRoll(null)
    if (screens.mode === 'both' && screens.active === 'prv' && prv && clientB) {
      // A clip plays at its saved speed, and the fader moves to it (ADR-0015).
      const saved = savedSpeed(clip)
      await loadInPrv(clip, { play: true, speed: saved })
      players.prv.setSpeed(saved)
      return true
    }
    if (!pgmPlayerId) return false
    const speed = savedSpeed(clip) // the clip's saved speed, not the fader's (ADR-0015)
    try {
      await cueClip(clip.groupId, clip.id, { player: pgmPlayerId, play: true, speed, program: true, secondsAfter })
    } catch (e) {
      return toast(`Could not play the clip: ${e instanceof Error ? e.message : String(e)}`), true
    }
    players.pgm.setSpeed(speed)
    setPgmClipId(clip.id)
    setPgmFromPlaylist(false)
    if (screens.mode === 'prv') toast(`Playing ${clip.name} on PGM`)
    return true
  }
  // The clip on PGM's player stops being PGM's when the program leaves that player (a Take, a camera cut) or a playlist takes the player over.
  const programPlayer = programClient !== undefined && programClient !== client ? programClient : null
  const lastProgramPlayer = useRef(programPlayer)
  useEffect(() => {
    if (lastProgramPlayer.current !== null && lastProgramPlayer.current !== programPlayer) setPgmClipId(null)
    lastProgramPlayer.current = programPlayer
  }, [programPlayer])
  const spaceRollOn = spaceRoll !== null && screens.mode === 'prv' && pgmClipId === spaceRoll.clipId
  useEffect(() => {
    if (spaceRoll !== null && !spaceRollOn) setSpaceRoll(null)
  }, [spaceRoll, spaceRollOn])
  // ... and when that player has itself gone back to live (the clip ended with Back to live, or the transport's Back to live): the clip is over (#66).
  const pgmWentLive = useWentLive(pgmClipId, players.pgm.view.motion.live)
  useEffect(() => {
    if (pgmWentLive) setPgmClipId(null)
  }, [pgmWentLive])
  // The playlist run and where it is. All of it follows the playlist the run is on, not the one open in the tab (#213).
  const playlistCtl = output?.playlist ?? null
  // The entry playing, and whether a run is going at all (running, paused or held).
  const playlistNow = playlistCtl?.runNow ?? null
  const playlistGoing = (playlistCtl?.playing ?? null) !== null || playlistNow !== null
  const onAirNow = take?.onAir ?? 'a'
  const screenSel: 'pgm' | 'prv' = screens.mode === 'both' && screens.active === 'prv' ? 'prv' : 'pgm'
  const sideOf = (screen: 'pgm' | 'prv'): 'a' | 'b' => (screen === 'pgm' ? onAirNow : onAirNow === 'a' ? 'b' : 'a')
  const screenOfSide = (side: 'a' | 'b'): 'pgm' | 'prv' => (side === onAirNow ? 'pgm' : 'prv')
  // The screen the replay says the run is on (ADR-0025): a run started elsewhere need not be on the selected one.
  const toldScreen = playlistCtl?.runScreen
  // The GROUP the run is on: it stays on it, so a Take moves the run to the other screen (ADR-0019).
  const toldSide = playlistCtl?.runSide ?? (toldScreen ? sideOf(toldScreen) : undefined)
  const runSide = useRef<'a' | 'b' | null>(null)
  if (toldSide) runSide.current = toldSide
  // Where the run started: the screen selected then, and which group was on air then, for while the replay does not say. Kept as state (not read from a
  // ref in render) so the Output panel can follow the roles.
  const [runStart, setRunStart] = useState<{ screen: 'pgm' | 'prv'; onAir: 'a' | 'b' } | null>(null)
  // A run is on the screen that was selected when it started (the entry that starts it is on that screen from its first render, before the effect has
  // noted it).
  const started = runStart ?? { screen: screenSel, onAir: onAirNow }
  const startedSide = started.screen === 'pgm' ? started.onAir : started.onAir === 'a' ? 'b' : 'a'
  const runGroup = (runStart ? runSide.current : null) ?? startedSide
  const runIsOnAir = toldScreen ? toldScreen === 'pgm' : runGroup === onAirNow
  const runAt: 'pgm' | 'prv' = runIsOnAir ? 'pgm' : 'prv'
  // The run takes its own screen only: a clip on the other one is shown as ever (#307).
  const runTakes = (screen: 'pgm' | 'prv') => playlistGoing && screen === runAt
  // PRV needs nothing here: its clip edit ends by itself when its player goes live (useClipping), so a click is then a plain PRV camera click.
  // By the group, not by `runAt`: the replay can say a Take before this page's screens have swapped their notes.
  const runNowOnPgm = playlistNow !== null && runGroup === onAirNow
  useEffect(() => {
    if (runNowOnPgm) setPgmClipId(null)
  }, [playlistNow, runNowOnPgm])
  // The clip that plays or is held on a screen's clip player (#60), for the Clips tab's red outline and Total / Played / Left. It is the one the
  // replay says (ADR-0025); while the shared socket is down, after a refresh the clip is found again by the cue's In. A playlist run is not a clip. The speed is the player's while above 0, else the last one above 0.
  const lastSpeeds = useRef({ pgm: 0, prv: 0 })
  for (const k of ['pgm', 'prv'] as const) {
    const sp = players[k].view.motion.speed
    if (typeof sp === 'number' && sp > 0) lastSpeeds.current[k] = sp
  }
  const runOn = (k: 'pgm' | 'prv', heldId: string | null, onClipPlayer: boolean): ClipRun | null => {
    if (!onClipPlayer) return null
    const clip = sharedClips ? (allClips.find((c) => c.id === sharedClips[k]?.id) ?? null) : clipOnPlayer(players[k].view, allClips, heldId)
    return clip ? clipRun(players[k].view, clip, lastSpeeds.current[k] || players[k].speed, k) : null
  }
  const pgmRun = runOn('pgm', pgmClipId, (sharedClips ? sharedClips.pgm !== null : pgmClipId !== null || programPlayer !== null) && !runTakes('pgm'))
  const prvHeld = prvClipId !== null || prvClip || prvClipping.open !== null
  const prvRun = runOn('prv', prvClipId, sharedClips ? sharedClips.prv !== null && (!runTakes('prv') || prvHeld === true) : prvHeld === true)
  // Stop on a playing clip holds its frame on the player the clip plays on (the run's screen), not on the selected screen.
  const stopRun = async (screenOf: 'pgm' | 'prv') => {
    try {
      await players[screenOf].client.send({ cmd: 'pause' })
      players[screenOf].setSpeed(1) // Stop: the fader goes back to 100 % (ADR-0015)
    } catch (e) {
      toast(`Could not stop the clip: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  // The speed fader follows what plays (ADR-0015). A playlist run: it moves to each entry's effective speed (the entry's own, else its clip's) when the
  // entry starts, so a move during one entry never reaches the next, and goes back to 100 % when the run ends or is stopped. A page that only comes to
  // an entry already playing (it opened or reconnected) did not see it start: the speed is the replay's, and it is left as it is (#307).
  const entryNow = playlistCtl && playlistCtl.runNow !== null ? (playlistCtl.playing?.items[playlistCtl.runNow] ?? null) : null
  const entrySpeed = entryNow ? effectiveSpeed(entryNow, allClips.find((c) => c.id === entryNow.clipId)) : null
  // By the entry's id: a reorder during the run moves the entry, it does not start it.
  const entryKey = playlistCtl?.playing && playlistCtl.runNow !== null ? `${playlistCtl.playing.id}:${entryNow?.entryId ?? playlistCtl.runNow}` : null
  const entrySpeedRef = useRef(entrySpeed)
  entrySpeedRef.current = entrySpeed
  const setters = useRef({ pgm: players.pgm.setSpeed, prv: players.prv.setSpeed })
  setters.current = { pgm: players.pgm.setSpeed, prv: players.prv.setSpeed }
  const entryWas = useRef<string | null>(null)
  useEffect(() => {
    const joined = playlistCtl?.joined
    if (entryKey !== null) {
      if (entryWas.current === null) {
        const side = toldSide ?? sideOf(screenSel)
        runSide.current = side
        setRunStart({ screen: screenOfSide(side), onAir: onAirNow })
      }
      const seenStart = !joined?.has(entryKey)
      joined?.clear()
      if (seenStart) setters.current[screenOfSide(runSide.current!)](entrySpeedRef.current ?? 1)
    } else if (entryWas.current !== null) {
      joined?.clear()
      setters.current[screenOfSide(runSide.current!)](1)
      runSide.current = null
      setRunStart(null)
    }
    entryWas.current = entryKey
  }, [entryKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // A single clip that reaches its end puts the fader back to 100 % (a looping clip does not end).
  const clipEnded = useRef({ pgm: false, prv: false })
  const endedNow = (k: 'pgm' | 'prv') => {
    const { cursor, cue } = players[k].view.motion
    return !!cursor && !!cue && BigInt(cursor.at.t) >= BigInt(cue.out.t)
  }
  const pgmEnded = endedNow('pgm')
  const prvEnded = endedNow('prv')
  useEffect(() => {
    for (const [k, ended] of [['pgm', pgmEnded], ['prv', prvEnded]] as const) {
      if (ended && !clipEnded.current[k] && endAction !== 'loop' && !runTakes(k) && (k === 'pgm' ? pgmRun : prvRun) !== null) setters.current[k](1)
      clipEnded.current[k] = ended
    }
  }, [pgmEnded, prvEnded])
  // A clip on a screen without the run comes first: the run on the other one does not take its times or its Stop (#307).
  const heldRuns = screens.active === 'prv' ? [prvRun, pgmRun] : [pgmRun, prvRun]
  const clipRunNow = pickRun(heldRuns.filter((r) => r !== null && !runTakes(r.screen))) ?? pickRun(heldRuns)
  const prvMarks = useMarks(prv?.groupId ?? '', players.prv.client, players.prv.view)
  const onPrv = drive.screen === 'prv'
  const [call, setCall] = useState<'stopping' | 'restarting' | null>(null)
  useEffect(() => {
    document.body.classList.add('rp-lock')
    return () => document.body.classList.remove('rp-lock')
  }, [])
  // Fit again when a panel appears or goes: the fit looks for its panels when it starts.
  // A popped-out window is not zoomed to the design (#47): only its Screens panel is fitted, to the window.
  useLayoutEffect(() => (panel ? (panel === 'screens' ? startSoloFit(app.current!) : undefined) : startFit(app.current!)), [shownKey, panel, split.share !== null])
  // The title of a popped-out window: `<panel name> · <group name>`.
  const panelName = panel ? PANEL_LABEL[panel].name : ''
  useEffect(() => {
    if (!panel) return
    const before = document.title
    document.title = `${panelName} · ${title}`
    return () => {
      document.title = before
    }
  }, [panel, panelName, title])
  // The arrow in the strip (#47): the panel opens in a window of its own and goes from this page. A blocked window leaves it here.
  const popGroup = session?.groupId ?? prv?.groupId
  const popOut = popGroup
    ? (id: PanelId) => {
        const { width, height } = POPUP_SIZE[id]
        const url = new URL(href(`replay/${encodeURIComponent(popGroup)}/${segmentOf(id)}`), window.location.href).href
        const win = window.open(url, popupName(popGroup, id), `popup,width=${width},height=${height}`)
        if (!win) return void toast('The browser blocked the new window. Allow popups for this page.')
        win.focus?.()
        if (shown[id]) toggle(id)
      }
    : undefined

  // Both calls go to the Open Replay API, not to Strom, so they work while the page says Offline.
  const run = async (kind: 'stopping' | 'restarting', job: () => Promise<ReplayStatus>) => {
    if (!session) return
    setCall(kind)
    try {
      session.onStatus(await job())
    } catch (e) {
      // A refused start names the cameras that failed the check.
      toast(e instanceof StartRefused ? [e.message, ...problemLines(e.report)].join(' ') : e instanceof Error ? e.message : String(e))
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
      () => void run('restarting', () => startReplay(session.groupId, session.srtUri ?? undefined)),
    )

  // The active screen's marks: what `[` `]` use, and what the Marks tab (#64) lists and goes by.
  const activeMarks = marksFor(drive, viewer.marks, prv ? prvMarks : undefined)

  // Beside the screens, or (screens hidden) a column of its own at the page's full height (#46).
  // Space on the clip that is open on the active screen plays it at its saved speed (ADR-0015); with none open, at 1x (#73).
  const driveClipping = clippingFor(drive, viewer.clipping, prv ? prvClipping : undefined)
  const openClipId = driveClipping?.open?.id ?? (drive.screen === 'pgm' ? pgmRun : prvRun)?.clipId ?? null
  const spaceSpeed = savedSpeed(allClips.find((c) => c.id === openClipId))
  const speedPanel = (
    <section className={`rp-panel speed ${shown.screens ? 'a-speed' : 'a-spd'}`}>
      <span className="lbl">Speed</span>
      <SpeedFader key={drive.screen} client={drive.client} view={drive.view} speed={drive.speed} setSpeed={drive.setSpeed} screen={drive.screen} />
    </section>
  )

  // The labels of each screen's track meters (#271) are those of the camera its sound comes from, which for a clip is the clip's camera.
  const channelsOf = (streamId: string | null | undefined) => store?.streams.find((s) => s.id === streamId)?.channels // `store` is always there; some tests stand in a partial snapshot
  const pgmChannels = channelsOf(quick?.streamId())
  const trackChannels = { pgm: pgmChannels, prv: prv ? channelsOf(prv.streamId()) : pgmChannels }

  // The entry playing, or null, for what is done to `screen`: a run shown here from the screen that is not selected is left alone by what is done to the other one.
  const entryOn = (screen: 'pgm' | 'prv') => (runAt !== screenSel && screen !== runAt ? null : (playlistCtl?.runNow ?? null))
  // While a clip or playlist entry plays on PGM, PGM's headphones sound as it goes out (#272).
  const clipOnPgm = pgmRun !== null || (playlistGoing && runIsOnAir) || (programPlayer !== null && players.pgm.view.motion.cue !== null)

  const progPanel = (
    <section className="rp-panel" id="prog">
              <Viewer hideScreens={!shown.screens} client={players.pgm.client} view={view} prv={prv ? { view: players.prv.view, angle: prv.angle, resumeSpeed: players.prv.speed, onClip: !players.prv.inert && !(prvCamera && prvClipId === null), clip: prvClipping.open ? { name: prvClipping.open.name, lengthMs: diffMs(prvClipping.open.outT, prvClipping.open.inT) } : null, onClose: () => prvClipping.closeClip('x') } : undefined} programUrl={programUrl} previewUrl={previewUrl} take={take ? { run: take.run, busy: take.busy } : undefined} mode={screens.mode} active={screens.active} onActivate={screens.activate} angle={angle} onAir={tally} resumeSpeed={speed} setResumeSpeed={setSpeed} meters={{ frame: meterFrame ?? {}, muted: { pgm: isMuted(players.pgm.view.motion.speed), prv: isMuted(players.prv.view.motion.speed) } }} channels={trackChannels} audioTracks={audioTracks} clipOnPgm={clipOnPgm} {...viewer} driven={{ client: drive.client, view: drive.view, resumeSpeed: drive.speed, setResumeSpeed: drive.setSpeed, marks: activeMarks, clipping: driveClipping, clipSpeed: spaceSpeed, strip: drive.strip, spaceTo: spaceRollOn && spaceRoll ? { client: players.pgm.client, speed: spaceRoll.speed, setSpeed: players.pgm.setSpeed, done: () => setSpaceRoll(null) } : undefined }} />
    </section>
  )
  const clipPanel = (
    <section className="rp-panel a-snab">
      {quick && <QuickPanel {...quick} client={drive.client} view={drive.view} speed={drive.speed} drive={drive} streamId={onPrv && prv ? prv.streamId : quick.streamId} clipping={quick.clipping} />}
    </section>
  )
  // What a camera tile or key also changes (#57): the playlist entry playing on PGM, or the clip loaded on the active screen.
  // A camera click on PRV with a playlist cued or playing there: the run ends (or the cued clip is cleared) so the camera can go live.
  const releasePrv = async () => {
    if (playlistCtl && entryOn('prv') !== null) await playlistCtl.stop()
    else if (prv) await clearClip(prv.flowGroupId ?? prv.groupId, prvPlayerId)
    // Clearing the clip also sends the cameras live (the API does it: this `live` goes to the clip player while PRV's bus still holds it).
    await players.prv.client.send({ cmd: 'live' })
    prvClipping.leave?.()
    setPrvClipId(null)
    setPrvFromPlaylist(false)
  }
  // The same on PGM: the run ends (or the cued clip is cleared) and PGM goes back to its live edge, so the camera is shown live.
  const releasePgm = async () => {
    if (playlistCtl && entryOn('pgm') !== null) await playlistCtl.stop()
    else if (pgmPlayerId) await clearClip(allClips.find((c) => c.id === pgmClipId)?.groupId ?? session?.groupId ?? '', pgmPlayerId)
    await players.pgm.client.send({ cmd: 'live' })
    setPgmClipId(null)
    setPgmFromPlaylist(false)
  }
  const sticky =
    angles?.streamIdOf && angles.indexOfStream
      ? stickyFor({
          screen: drive.screen,
          indexOf: angles.indexOfStream,
          streamIdOf: angles.streamIdOf,
          playlist: playlistCtl ? { open: playlistCtl.playing, now: entryOn(drive.screen) } : null, // the run's playlist, not the one open in the tab
          clips: allClips,
          prvClip: prvClipping.open,
          pgmClip: pgmClipId ? (allClips.find((c) => c.id === pgmClipId) ?? null) : null,
          editClip: viewer.clipping?.open ?? null,
          save: { clip: actions.setClipCamera, item: actions.setItemCamera },
          prvFromPlaylist,
          pgmFromPlaylist,
          releasePgm,
          prvRunning: drive.screen === 'prv' && entryOn('prv') !== null,
          releasePrv,
          recuePrv: (clip, streamId) => cueClip(prv?.flowGroupId ?? clip.groupId, clip.id, { player: prvPlayerId, streamId, play: false, program: true, keepPosition: true, secondsAfter }),
        })
      : undefined
  // ONE strip video (ADR-0019, one switcher): the same stream under whichever screen is active. The backend moves it to the cameras of the group that holds the
  // active screen's role (`onStrip`, below), and the tiles and the outline are the active screen's: its group, its program. The one <Angles> stays mounted,
  // so switching screens or a Take never reconnects the video.
  const stripAngles = drive.screen === 'prv' && prvAngles ? prvAngles : angles
  const camerasPanel = (
    <section className="rp-panel a-ang">
      {/* With the left upper / lower handle set (#257) the panel's height is given, so the strip is sized to it too. */}
      {stripAngles && <Angles key="strip" {...stripAngles} sticky={sticky} screen={drive.screen} fill={stripAngles.fill || leftSplit.share !== null} />}
    </section>
  )
  // The Output panel reports the roles: PGM's clip is the one its player holds; without clip players it is the cameras' open clip.
  const pgmOpen = pgmPlayerId || programPlayer !== null ? (pgmRun ? (allClips.find((c) => c.id === pgmRun.clipId) ?? null) : null) : (viewer.clipping?.open ?? null)
  const libraryPanel = (
    <section className="rp-panel a-pl">
      {side && viewer.clipping && <SidePanel client={client} clipping={viewer.clipping} speed={speed} setSpeed={setSpeed} prv={prvLoad} mode={screens.mode} cue={cueHere} playOn={playHere} cuedView={screens.mode === 'prv' && pgmPlayerId ? players.pgm.view : drive.view} run={clipRunNow} noBar={clipRunNow !== null && runTakes(clipRunNow.screen)} stopRun={stopRun} clipScreens={{ pgm: screens.mode === 'prv' ? null : (pgmRun?.clipId ?? null), prv: runTakes('prv') ? null : (prvRun?.clipId ?? null) }} playScreen={screenSel} entryScreen={runIsOnAir ? 'pgm' : 'prv'} marks={activeMarks} marksTab={marksOn} pgm={{ view, open: runTakes('pgm') ? null : pgmOpen }} {...side} />}
    </section>
  )
  const outputPanel = (
    <section className="rp-panel a-ut">
      <OutputPanel
        client={client}
        view={view}
        clipping={{ open: pgmOpen }}
        prv={{ view: players.prv.view, open: prvClipping.open }}
        runOnAir={runIsOnAir}
        playlist={output?.playlist ?? null}
        tab={output?.tab ?? 'clips'}
        groupId={side?.groupId}
      />
    </section>
  )

  const signedOutNotice = signedOut && (
    <div className="rp-signedout" role="alert">
      <span>Your sign-in has run out, so changes cannot be saved. Signing in again does not change what is on PGM.</span>
      <button type="button" onClick={signInAgain}>
        Sign in again
      </button>
    </div>
  )

  // A popped-out window (#47): the one panel under a small header, filling the window. Its own PRV / PGM switch picks the screen its controls and keys drive.
  if (panel) {
    const solo = { screens: progPanel, speed: speedPanel, clip: clipPanel, cameras: camerasPanel, library: libraryPanel, output: outputPanel }[panel]
    return (
      <>
        <div className="rp solo" data-screen={drive.screen} data-prv-only={screens.mode === 'prv' ? '' : undefined} ref={app}>
          <header className="rp-head">
            <h1>{PANEL_LABEL[panel].name}</h1>
            {panel === 'screens' ? <ViewSwitch mode={screens.mode} onChange={screens.setMode} onActivate={screens.activate} /> : <ScreenPick active={screens.active} onPick={screens.setMode} />}
          </header>
          {signedOutNotice}
          <main>{solo}</main>
        </div>
        <OverlayHost />
      </>
    )
  }

  return (
    <>
      <div className="rp" data-screen={drive.screen} data-prv-only={screens.mode === 'prv' ? '' : undefined} data-signed-out={signedOut ? '' : undefined} ref={app}>
        <header className="rp-head">
          <h1>{title}</h1>
          <ViewSwitch mode={screens.mode} onChange={screens.setMode} onActivate={screens.activate} />
          <PanelStrip shown={shown} toggle={toggle} marksOn={marksOn} toggleMarks={toggleMarks} hideMenu={hideMenu} toggleHideMenu={toggleHideMenu} popOut={popOut} />
          {graphics && <DskButtons {...graphics} />}
          <span className="sp" />
          {signedOut ? (
            <span className="rp-pill warn">
              <i />
              Sign-in has run out
            </span>
          ) : connected ? (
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
          {session && (
            <>
              <button
                type="button"
                className="rp-hbtn"
                disabled={call !== null}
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
        {signedOutNotice}
        <main
          style={
            {
              ...gridVars(gridFor(shown, speedColumnFor(shown), split.share, { left: leftSplit.share, right: rightSplit.share })),
              '--rp-phone-areas': phoneAreas(shown),
              // A right side without a position of its own stays level with the left one, as the default layout has it.
              '--rp-left': leftSplit.share ?? undefined,
              '--rp-right': rightSplit.share ?? leftSplit.share ?? undefined,
            } as CSSProperties
          }
          data-split={split.share !== null ? '' : undefined}
          data-rows={leftSplit.share !== null || rightSplit.share !== null ? '' : undefined}
          data-upper={leftSplit.share ?? undefined}
        >
          {/* The two sides: `display: contents` (the panels sit in main's grid) until an upper / lower split is set (#257). */}
          <div className="rp-col rp-cl">
            <div className={`a-top${shown.screens && shown.speed ? '' : ' no-speed'}`}>
              {progPanel}
              {shown.screens && shown.speed && speedPanel}
            </div>
            {shown.clip && clipPanel}
            {shown.cameras && camerasPanel}
          </div>
          {speedColumnFor(shown) && speedPanel}
          <div className="rp-col rp-cr">
            {shown.library && libraryPanel}
            {shown.output && outputPanel}
          </div>
          <SplitHandle split={split} />
          <SplitHandle split={leftSplit} />
          <SplitHandle split={rightSplit} />
        </main>
      </div>
      <OverlayHost />
    </>
  )
}
