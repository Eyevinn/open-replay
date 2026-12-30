import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createTagStore } from '../replayPage/chipMenus'
import type { CardRowHooks } from '../replayPage/CardRows'
import { programLabel, useMixerPoll } from '../lib/useProgramAngle'
import { flowIdOfSource, programFeeder, runPlayerFor } from '../replayPage/feeders'
import { useViewScreens } from '../replayPage/viewScreens'
import { useReplayShared, useSharedView } from '../lib/replayShared/useReplayShared'
import { transportRoute } from '../lib/replayShared/live'
import { useOptionalReplayClient, useReplayApi, useReplayClient } from '../lib/replayV3/useReplayV3'
import { prvGroupOf, replayStatus, type FlowStatus, type Mixer, type ReplayStatus, type Side } from '../lib/replayApi'
import { setActiveScreen, setInPoint, setSetSpeed, takeReplay } from '../lib/replaySetsApi'
import { guardedTake } from '../lib/takeGuard'
import { beginOwnTake, endOwnTake, ownTakeActive } from '../lib/ownTake'
import { useReplayView } from '../lib/replayV3/useReplayV3'
import type { ReplayView } from '../lib/replayV3/types'
import { useProgramMeters } from '../lib/meters/useProgramMeters'
import { actions, loadLibrary, useData } from '../state/store'
import { toast } from '../replayPage/overlays'
import { usePlaylistCtl } from '../replayPage/usePlaylistCtl'
import { useRunScreen } from '../replayPage/useRunScreen'
import { useCardClip, type CardCtl } from '../replayPage/useCardClip'
import { useClipping } from '../replayPage/useClipping'
import { useMarks } from '../replayPage/useMarks'
import type { PanelId } from '../replayPage/panelsLogic'
import { ReplayPage } from '../replayPage/ReplayPage'
import { useOutputSettings } from '../replayPage/useOutputSettings'
import { bindClipEnd, clipEndSeen } from '../replayPage/clipEndStore'
import { loadTab, type SideTab } from '../replayPage/clipsTabLogic'

type Running = Extract<ReplayStatus, { running: true }>

/** A running replay: the page when Strom serves replay API v3, otherwise `fallback` (it says what is wrong). */
export function RunningReplay({ groupId, title, panel, status, fallback, onStatus }: { groupId: string; title: string; panel?: PanelId; status: Running; fallback: ReactNode; onStatus: (status: ReplayStatus) => void }) {
  const api = useReplayApi(status.stromUrl)
  if (!api) return <p className="muted">Connecting to the replay…</p>
  return api.version >= 2 && status.prv ? <V3Page groupId={groupId} title={title} panel={panel} status={status} onStatus={onStatus} /> : <>{fallback}</>
}

/**
 * The replay's four connections (ADR-0019), one per PHYSICAL group: the cameras of group a and of group b, and the clip player of each. They are
 * made from the groups' own ids and live as long as the replay, so a Take (which only swaps which group each screen shows) creates, closes and
 * reconnects nothing, and the group that becomes PGM or PRV already has its view. A screen picks its group's connections by its `side`.
 */
function usePhysicalClients(pgm: FlowStatus, prv: FlowStatus) {
  // A status without sides (a backend from before ADR-0019) has none to tell the groups apart by: PGM's flow is a, PRV's is b, as it always was.
  const distinct = pgm.side !== prv.side
  const sideOf = { pgm: distinct ? pgm.side : 'a', prv: distinct ? prv.side : 'b' } as Record<'pgm' | 'prv', Side>
  const flows: Record<Side, FlowStatus> = { a: sideOf.pgm === 'a' ? pgm : prv, b: sideOf.pgm === 'b' ? pgm : prv }
  const open = (f: FlowStatus, group: string) => ({ baseUrl: f.stromUrl, flowId: f.flowId, group })
  const hasA = (f: FlowStatus) => f.clipPlayers.some((c) => c.player === 'a')
  const cams = { a: useReplayClient(open(flows.a, flows.a.group)), b: useReplayClient(open(flows.b, flows.b.group)) }
  const clips = {
    a: useOptionalReplayClient(hasA(flows.a) ? open(flows.a, `${flows.a.group}-a`) : null),
    b: useOptionalReplayClient(hasA(flows.b) ? open(flows.b, `${flows.b.group}-a`) : null),
  }
  return { sideOf, cams, clips }
}
type Physical = ReturnType<typeof usePhysicalClients>

/**
 * The players of one screen's flow (ADR-0013): the cameras' replay group, its clip player (in a group of its own), and which of them feeds the
 * flow's program now, from its strip switcher. They are the connections of the group that holds the screen's role now, picked, not made.
 */
function screenPlayers(flow: FlowStatus, mixer: Mixer, phys: Physical, screen: 'pgm' | 'prv') {
  const side = phys.sideOf[screen]
  const client = phys.cams[side]
  const clientA = phys.clips[side]
  const feeder = programFeeder(mixer, flow.clipPlayers)
  const clientFor = { cameras: client, a: clientA }
  const programClient = (feeder && clientFor[feeder]) || client
  // The clip player a clip or a playlist is cued on in this flow: the one on its program already, else A.
  const runPlayer = runPlayerFor(feeder, flow.clipPlayers)
  return { client, clientFor, feeder, programClient, runPlayer, runClient: runPlayer ? clientFor[runPlayer] : null }
}

function V3Page({ groupId, title, panel, status, onStatus }: { groupId: string; title: string; panel?: PanelId; status: Running; onStatus: (status: ReplayStatus) => void }) {
  // The replay is two flows that share nothing (ADR-0013): PGM, and PRV for finding and preparing a moment. The page only renders with both.
  const prvStatus = status.prv!
  const prvGroupId = prvGroupOf(groupId)
  // The replay's shared state over one socket (ADR-0025): the cameras on the screens and the active screen. While it is down the page polls and uses REST as before.
  const socket = useReplayShared(groupId)
  const shared = useSharedView(socket)
  const sharedState = shared.connected && shared.state?.running ? shared.state : null
  // "At clip end" is the replay set's (ADR-0025): the page holds what the socket says, also while the replay itself is not running.
  useEffect(() => bindClipEnd(groupId), [groupId])
  const sharedEnd = shared.connected ? shared.state?.clipEndAction : undefined
  useEffect(() => {
    if (sharedEnd) clipEndSeen(sharedEnd)
  }, [sharedEnd])
  const [mixers, setMixers] = useMixerPoll(groupId, status, { shared: sharedState })
  // Take (ADR-0019): the API swaps program and preview of the one switcher and the roles; the status is read again, so each screen shows the group that holds its role now.
  // The program and preview videos are the switcher's two outputs and the strip is one stream: they keep their connections. Only the controllers and the strip's cameras follow the new groups.
  const [taking, setTaking] = useState(false)
  // The button comes back after a failure, and after 12 s whatever happens, with the error shown (guardedTake).
  // Only the Take call itself can fail the Take. A status read that fails after a good Take must not read as a failed Take: the operator would try again and swap back.
  const refresh = async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return onStatus(await replayStatus(groupId))
      } catch {
        if (attempt >= 1) return void toast('Taken, but could not read the new state. Reload the page if the screens look wrong.')
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
  }
  const take = () => {
    // The status polls may see the swap before this answer is handled: they must not call it a Take from somewhere else.
    beginOwnTake()
    return guardedTake(
      async () => {
        await takeReplay(groupId)
        await refresh()
      },
      // After 12 s the Take may still have landed late: read the status once more before the button allows another.
      { setBusy: setTaking, onError: (message) => toast(message), afterTimeout: () => replayStatus(groupId).then(onStatus) },
    ).finally(endOwnTake)
  }
  // A Take from another window or a panel moves the group on air: read the status again so each screen shows the group that holds its role now.
  const sharedOnAir = sharedState?.onAir
  useEffect(() => {
    if (sharedOnAir && sharedOnAir !== status.onAir && !ownTakeActive()) void refresh()
  }, [sharedOnAir]) // eslint-disable-line react-hooks/exhaustive-deps
  const mixer = mixers.pgm
  const phys = usePhysicalClients(status, prvStatus)
  const pgm = screenPlayers(status, mixers.pgm, phys, 'pgm')
  const prv = screenPlayers(prvStatus, mixers.prv, phys, 'prv')
  // The transport commands of the player on each screen's bus go over the shared socket while it is open (the others stay on Strom's own socket).
  useEffect(() => {
    pgm.programClient.setRoute(transportRoute(groupId, 'pgm'))
    prv.programClient.setRoute(transportRoute(groupId, 'prv'))
    return () => {
      pgm.programClient.setRoute(null)
      prv.programClient.setRoute(null)
    }
  }, [pgm.programClient, prv.programClient, groupId])
  const { client, programClient } = pgm
  const view = useReplayView(client)
  const prvView = useReplayView(prv.client)
  // The program meters (ADR-0018): one feed for PGM and PRV, opened again when the replay is started again (new flows).
  const meterFrame = useProgramMeters(groupId, `${status.flowId}|${prvStatus.flowId}`)
  // The camera selected now is the one on program; the cameras are the running replay's own, in mixer input order (ADR-0006).
  const { outputs } = useData()
  const program = mixer.program
  const cameras = status.cameras
  useEffect(() => actions.setCameras(groupId, cameras), [groupId, cameras])
  const { clips: all } = useData()
  const groupClips = useMemo(() => all.filter((c) => c.groupId === groupId), [all, groupId])
  const cardRef = useRef<CardCtl | null>(null)
  // The camera a clip or mark is cut on: the one on program, or, while a clip player is on program (a clip or a playlist), the
  // camera that clip is playing. A clip player's input is not a camera, so it cannot be looked up by the program's number.
  const programView = useReplayView(programClient)
  const streamId = () => (pgm.feeder === 'a' ? flowIdOfSource(programView.angles[0]?.source) : program === null ? null : (cameras[program]?.flowId ?? null))
  // PRV's camera: the one on PRV's program, or, while a clip player is on it, the camera that clip is playing.
  const prvProgramView = useReplayView(prv.programClient)
  const prvStreamId = () => (prv.feeder === 'a' ? flowIdOfSource(prvProgramView.angles[0]?.source) : mixers.prv.program === null ? null : (cameras[mixers.prv.program]?.flowId ?? null))
  // The angle menu's cameras: the running replay's own, in key order (ADR-0006), the ones with a flow.
  const cameraChoices = useMemo(() => cameras.flatMap((c) => (c.flowId ? [{ streamId: c.flowId, label: c.label || `Camera ${c.index + 1}` }] : [])), [cameras])
  const stopRun = useRef<() => void>(() => undefined)
  // The waiting In is the replay's (ADR-0025): PGM's and PRV's marking read and write the same one.
  const sharedIn = { value: sharedState ? sharedState.inPoint : undefined, set: (p: { t: string; at: number }) => setInPoint(groupId, p) }
  const clipping = useClipping(groupId, client, streamId, {
    view,
    sharedIn,
    // Loading a clip from elsewhere, Replay or going back to live ends a playlist run (#10).
    stopPlaylist: () => stopRun.current(),
    onSaved: (c) => cardRef.current?.saved(c),
    camera: {
      indexOf: (streamId) => {
        const i = cameras.findIndex((c) => c.flowId === streamId)
        return i < 0 ? null : i
      },
      program,
      onProgram: (p) => setMixers({ pgm: { program: p } }),
    },
  })
  const card = useCardClip(groupClips, clipping.open?.id ?? null)
  cardRef.current = card
  // One tag list and one set of playlist-run hooks for the whole page: the Last clip card and the Clips tab share them.
  // #10: the open playlist, its Next pointer, the backend's run of it (isPlaying) and the hooks about them (onPlaylistJoin,
  // onPlaylistLeave, afterPlaylistDelete).
  const tagStore = useMemo(() => createTagStore(groupId), [groupId])
  // A change another client saved (or this one, or the server): read the named list again. The timed reload stays as the backup.
  useEffect(
    () =>
      socket.onLibrary((lists) => {
        if (lists.some((l) => l !== 'tags')) void loadLibrary()
        if (lists.includes('tags')) void tagStore.refresh().catch((e) => console.warn('could not read the tags', e))
      }),
    [socket, tagStore],
  )
  // Seconds after (#11): a playlist run is started with it, counted in frames at the group's frame rate.
  const after = useOutputSettings(view.grid.outputFrameNs)
  // The selected screen is held here for the page. A playlist runs on a clip player of the selected screen's own flow and is cut to that flow's
  // program (ADR-0013): select PGM to put it on air, PRV to try it. The other screen is not touched.
  // The active screen is the replay's, shared with the other windows; a popped-out window keeps its own (#47) and neither reads nor writes it.
  const screens = useViewScreens(panel ? {} : { shared: { screen: sharedState?.activeScreen ?? null, set: (s) => setActiveScreen(groupId, s) } })
  // The set speeds are shared the same way, by group; a popped-out window keeps its own. The backend maps the screen written back to its group.
  const speedOf = (side: Side) => [sharedState?.screens.pgm, sharedState?.screens.prv].find((s) => s?.side === side)?.setSpeed ?? 1
  const speeds = panel
    ? undefined
    : {
        values: sharedState ? { a: speedOf('a'), b: speedOf('b') } : null,
        set: (side: Side, speed: number) => setSetSpeed(groupId, (sharedState ? sharedState.screens.pgm.side : status.onAir) === side ? 'pgm' : 'prv', speed),
      }
  // With both on view that is the selected screen; with PRV alone on view it still goes on PGM, with a notice.
  const onPrv = screens.mode === 'both' && screens.active === 'prv'
  // A run started elsewhere (another window, a panel, the API) is shown too: the shared state says on which screen it is and when it changes, and
  // the page reads it over REST (ADR-0025).
  const sharedRuns = { pgm: sharedState?.screens.pgm.playlist ?? null, prv: sharedState?.screens.prv.playlist ?? null }
  const followed = useRunScreen(onPrv ? 'prv' : 'pgm', sharedRuns)
  const followedRun = sharedRuns[followed.screen]
  const ctl = usePlaylistCtl(groupId, {
    secondsAfter: after.seconds,
    player: onPrv ? prv.runPlayer : pgm.runPlayer,
    runGroup: onPrv ? prvGroupId : groupId,
    takes: true,
    shared: {
      watch: { groupId: followed.screen === 'prv' ? prvGroupId : groupId, player: (followed.screen === 'prv' ? prv.runPlayer : pgm.runPlayer) ?? 'a' },
      changed: sharedState ? JSON.stringify([shared.snapshots, followed.screen, followedRun?.playlistId, followedRun?.state, followedRun?.entryId]) : undefined,
      active: followedRun !== null,
      playing: [sharedRuns.pgm, sharedRuns.prv].flatMap((r) => (r ? [r.playlistId] : [])),
      screen: followedRun ? followed.screen : undefined,
      side: followedRun ? sharedState?.screens[followed.screen].side : undefined,
      snapshot: sharedState ? { n: shared.snapshots ?? 0, runs: [sharedRuns.pgm, sharedRuns.prv].flatMap((r) => (r ? [r] : [])) } : undefined,
      onPlayed: followed.reset,
    },
  })
  const playlist = screens.mode === 'prv' ? { ...ctl, play: (from?: number) => (toast('Playing the playlist on PGM'), ctl.play(from)) } : ctl
  const [tab, setTab] = useState<SideTab>(loadTab)
  const hooks: CardRowHooks = playlist.hooks
  stopRun.current = () => {
    // A run on the other screen is not the operator's to end by what is done here.
    if (playlist.runScreen !== undefined && playlist.runScreen !== (onPrv ? 'prv' : 'pgm')) return
    if (playlist.open && playlist.isPlaying(playlist.open)) void playlist.stop()
  }
  const marks = useMarks(groupId, client, view, clipping.gotoMark, programClient === client ? undefined : { client: programClient, view: programView, strip: client })
  const indexOfStream = (id: string) => {
    const i = cameras.findIndex((c) => c.flowId === id)
    return i < 0 ? null : i
  }
  // The camera the strip outlines: the one on program, or, while the flow's clip player is on program, the camera that player shows: as the replay
  // says (ADR-0025), and while the shared socket is down as the player itself says (which keeps a tile outlined on PRV after a refresh).
  const shownProgram = (screen: 'pgm' | 'prv', mixer: Mixer, feeder: string | null, programView: { angles: { source?: string | null }[] }): number | null => {
    if (feeder !== 'a') return mixer.program
    const camera = sharedState?.screens[screen].clip?.camera
    if (camera !== undefined && camera !== null) return camera
    const id = flowIdOfSource(programView.angles[0]?.source)
    return (id ? indexOfStream(id) : null) ?? mixer.program
  }
  const anglesOf = (screen: 'pgm' | 'prv', flowGroupId: string, flow: FlowStatus, levels: ReplayView['audioLevels'], mixer: Mixer, onProgram: (p: number) => void, feeder: string | null, programView: { angles: { source?: string | null }[] }) => ({ groupId: flowGroupId, sources: flow.sources, strip: flow.strip, levels, streamIdOf: (i: number) => cameras[i]?.flowId ?? null, indexOfStream, program: shownProgram(screen, mixer, feeder, programView), onProgram })
  return (
    <ReplayPage
      title={title}
      panel={panel}
      session={{ groupId, srtUri: status.srtUri ?? null, outputName: outputs.find((o) => o.uri.trim() === status.srtUri)?.name ?? 'its output', onStatus }}
      marks={marks}
      clipping={clipping}
      output={{ playlist, tab }}
      client={client}
      clientB={prv.runClient}
      prvPlayerId={prv.runPlayer ?? 'a'}
      pgmPlayerId={pgm.runPlayer}
      screens={screens}
      speeds={speeds}
      sharedClips={sharedState ? { pgm: sharedState.screens.pgm.clip, prv: sharedState.screens.prv.clip } : undefined}
      programClient={programClient}
      prvClient={prv.programClient}
      prvCamera={prv.feeder === 'cameras'}
      prvCanLoad={prv.runPlayer !== null}
      programUrl={status.programUrl}
      previewUrl={prvStatus.programUrl}
      audioTracks={{ pgm: status.audioTracks, prv: prvStatus.audioTracks }}
      quick={{ groupId, streamId, card, clipping, tagStore, hooks, cameraName: (id) => cameras.find((c) => c.flowId === id)?.label || undefined }}
      side={{ groupId, cameras: cameraChoices, card, tagStore, hooks, playlist, onTab: setTab, cameraName: (id) => cameras.find((c) => c.flowId === id)?.label || undefined }}
      angle={programLabel(status, mixers.pgm)}
      prv={{
        groupId,
        flowGroupId: prvGroupId,
        streamId: prvStreamId,
        angle: programLabel(prvStatus, mixers.prv),
        onSaved: (c) => cardRef.current?.saved(c),
        sharedIn,
      }}
      meterFrame={meterFrame}
      take={{ run: take, busy: taking, onAir: status.onAir }}
      graphics={{ replayId: groupId, flowId: shared.state?.flowId ?? null, layers: shared.state?.running ? shared.state.graphics : undefined, connected: shared.connected }}
      angles={anglesOf('pgm', groupId, status, view.audioLevels, mixers.pgm, (p) => setMixers({ pgm: { program: p } }), pgm.feeder, programView)}
      prvAngles={anglesOf('prv', prvGroupId, prvStatus, prvView.audioLevels, mixers.prv, (p) => setMixers({ prv: { program: p } }), prv.feeder, prvProgramView)}
    />
  )
}
