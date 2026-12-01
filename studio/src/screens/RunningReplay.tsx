import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createTagStore } from '../replayPage/chipMenus'
import type { CardRowHooks } from '../replayPage/CardRows'
import { programLabel, useMixerPoll } from '../lib/useProgramAngle'
import { flowIdOfSource, prvPlayerFor, runPlayerFor, screenFeeders } from '../replayPage/feeders'
import { useViewScreens } from '../replayPage/viewScreens'
import { useOptionalReplayClient, useReplayApi, useReplayClient } from '../lib/replayV3/useReplayV3'
import type { ReplayStatus } from '../lib/replayApi'
import { useReplayView } from '../lib/replayV3/useReplayV3'
import { actions, useData } from '../state/store'
import { usePlaylistCtl } from '../replayPage/usePlaylistCtl'
import { useCardClip, type CardCtl } from '../replayPage/useCardClip'
import { useClipping } from '../replayPage/useClipping'
import { useMarks } from '../replayPage/useMarks'
import type { PanelId } from '../replayPage/panelsLogic'
import { ReplayPage } from '../replayPage/ReplayPage'
import { useOutputSettings } from '../replayPage/useOutputSettings'
import { loadTab, type SideTab } from '../replayPage/clipsTabLogic'

type Running = Extract<ReplayStatus, { running: true }>

/** A running replay: the page when Strom serves replay API v3, otherwise `fallback` (it says what is wrong). */
export function RunningReplay({ groupId, title, panel, status, fallback, onStatus }: { groupId: string; title: string; panel?: PanelId; status: Running; fallback: ReactNode; onStatus: (status: ReplayStatus) => void }) {
  const api = useReplayApi(status.stromUrl)
  if (!api) return <p className="muted">Connecting to the replay…</p>
  return api.version >= 2 ? <V3Page groupId={groupId} title={title} panel={panel} status={status} onStatus={onStatus} /> : <>{fallback}</>
}

function V3Page({ groupId, title, panel, status, onStatus }: { groupId: string; title: string; panel?: PanelId; status: Running; onStatus: (status: ReplayStatus) => void }) {
  const [mixer, setMixer] = useMixerPoll(groupId, status)
  const client = useReplayClient({ baseUrl: status.stromUrl, flowId: status.flowId, group: status.group })
  // Clip player B has a replay group of its own (`studio-<group>-b`); it is PRV's player while a clip is on PRV (#41).
  // Clip player A (playlists) has one too: it can be what is on program, and then PGM follows it (ADR-0007).
  const clientA = useOptionalReplayClient(status.clipPlayers.some((p) => p.player === 'a') ? { baseUrl: status.stromUrl, flowId: status.flowId, group: `${status.group}-a` } : null)
  const clientB = useOptionalReplayClient(status.clipPlayers.some((p) => p.player === 'b') ? { baseUrl: status.stromUrl, flowId: status.flowId, group: `${status.group}-b` } : null)
  const view = useReplayView(client)
  // Which group feeds each screen now: the program and preview inputs say whether it is a camera, clip player A or clip player B.
  const feeders = screenFeeders(mixer, status.clipPlayers)
  const clientFor = { cameras: client, a: clientA, b: clientB }
  const programClient = (feeders.pgm && clientFor[feeders.pgm]) || client
  const prvClient = feeders.prvOwn && feeders.prv ? (clientFor[feeders.prv] ?? null) : null
  // The camera selected now is the one on program; the cameras are the running replay's own, in mixer input order (ADR-0006).
  const { outputs } = useData()
  const program = mixer.program
  const cameras = status.cameras
  useEffect(() => actions.setCameras(groupId, cameras), [groupId, cameras])
  const { clips: all } = useData()
  const groupClips = useMemo(() => all.filter((c) => c.groupId === groupId), [all, groupId])
  const cardRef = useRef<CardCtl | null>(null)
  // The camera a clip or mark is cut on: the one on program, or, while a clip player is on program (a Take of a clip or a playlist), the
  // camera that clip is playing. A clip player's input is not a camera, so it cannot be looked up by the program's number.
  const programView = useReplayView(programClient)
  const streamId = () => (feeders.pgm === 'a' || feeders.pgm === 'b' ? flowIdOfSource(programView.angles[0]?.source) : program === null ? null : (cameras[program]?.flowId ?? null))
  // PRV's camera: the one on clip player B at a time of its own (ADR-0007), else the mixer's preview source.
  const previewCamera = mixer.previewCamera ?? null
  // PRV's clip player: B, or A while B is what is on program after a Take, so that PRV always has a player of its own (ADR-0007).
  const prvPlayer = prvPlayerFor(feeders, status.clipPlayers)
  const prvInput = prvPlayer ? (status.clipPlayers.find((p) => p.player === prvPlayer)?.index ?? null) : null
  const prvStreamId = () => (previewCamera !== null ? (cameras[previewCamera]?.flowId ?? null) : mixer.preview === null ? null : (cameras[mixer.preview]?.flowId ?? null))
  // The angle menu's cameras: the running replay's own, in key order (ADR-0006), the ones with a flow.
  const cameraChoices = useMemo(() => cameras.flatMap((c) => (c.flowId ? [{ streamId: c.flowId, label: c.label || `Camera ${c.index + 1}` }] : [])), [cameras])
  const stopRun = useRef<() => void>(() => undefined)
  const clipping = useClipping(groupId, client, streamId, {
    view,
    // Loading a clip from elsewhere, Replay or going back to live ends a playlist run (#10).
    stopPlaylist: () => stopRun.current(),
    onSaved: (c) => cardRef.current?.saved(c),
    camera: {
      indexOf: (streamId) => {
        const i = cameras.findIndex((c) => c.flowId === streamId)
        return i < 0 ? null : i
      },
      program,
      onProgram: (p) => setMixer({ ...mixer, program: p }),
    },
  })
  const card = useCardClip(groupClips, clipping.open?.id ?? null)
  cardRef.current = card
  // One tag list and one set of playlist-run hooks for the whole page: the Last clip card and the Clips tab share them.
  // #10: the open playlist, its Next pointer, the backend's run of it (isPlaying) and the hooks about them (onPlaylistJoin,
  // onPlaylistLeave, afterPlaylistDelete).
  const tagStore = useMemo(() => createTagStore(groupId), [groupId])
  // Seconds after (#11): a playlist run is started with it, counted in frames at the group's frame rate.
  const after = useOutputSettings(view.grid.outputFrameNs)
  // The selected screen is held here so that the playlist's run can follow it: PGM runs a playlist on clip player A and puts it on
  // air, PRV runs it on clip player B in preview. While B is what is on program (after a Take) PRV has no player to run it on.
  const screens = useViewScreens()
  const playlist = usePlaylistCtl(groupId, { secondsAfter: after.seconds, player: runPlayerFor(screens.active, feeders, status.clipPlayers), takes: screens.active === 'pgm' })
  const [tab, setTab] = useState<SideTab>(loadTab)
  const hooks: CardRowHooks = playlist.hooks
  stopRun.current = () => {
    if (playlist.open && playlist.isPlaying(playlist.open)) void playlist.stop()
  }
  const marks = useMarks(groupId, client, view, clipping.gotoMark)
  return (
    <ReplayPage
      title={title}
      panel={panel}
      session={{ groupId, srtUri: status.srtUri ?? null, outputName: outputs.find((o) => o.uri.trim() === status.srtUri)?.name ?? 'its output', onStatus }}
      marks={marks}
      clipping={clipping}
      output={{ playlist, tab }}
      client={client}
      clientB={prvPlayer ? clientFor[prvPlayer] : null}
      prvPlayerId={prvPlayer ?? 'b'}
      pgmPlayerId={status.clipPlayers.length > 0 ? runPlayerFor('pgm', feeders, status.clipPlayers) : null}
      screens={screens}
      programClient={programClient}
      prvClient={prvClient}
      prvCamera={previewCamera !== null}
      prvCanLoad={prvPlayer !== null}
      programUrl={status.programUrl}
      previewUrl={status.previewUrl}
      quick={{ groupId, streamId, cameras: cameraChoices, card, clipping, tagStore, hooks, cameraName: (id) => cameras.find((c) => c.flowId === id)?.label || undefined }}
      side={{ groupId, cameras: cameraChoices, card, tagStore, hooks, playlist, onTab: setTab, cameraName: (id) => cameras.find((c) => c.flowId === id)?.label || undefined }}
      angle={programLabel(status, mixer)}
      prv={{
        groupId,
        streamId: prvStreamId,
        angle: programLabel(status, { ...mixer, program: previewCamera ?? mixer.preview }),
        onSaved: (c) => cardRef.current?.saved(c),
      }}
      take={{ groupId, program: mixer.program, preview: mixer.preview, onMixer: (m) => setMixer({ ...m, previewCamera: null }) }}
      angles={{ groupId, sources: status.sources, streamIdOf: (i) => cameras[i]?.flowId ?? null, indexOfStream: (id) => { const i = cameras.findIndex((c) => c.flowId === id); return i < 0 ? null : i }, program: mixer.program, onProgram: (program) => setMixer({ ...mixer, program }), preview: previewCamera ?? mixer.preview, prvOnClipPlayer: prvPlayer !== null, onPreview: (index, player) => { const input = status.clipPlayers.find((p) => p.player === player)?.index ?? prvInput; setMixer(prvPlayer !== null && input !== null ? { ...mixer, preview: input, previewCamera: index } : { ...mixer, preview: index }) } }}
    />
  )
}
