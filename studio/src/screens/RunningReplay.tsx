import type { ReactNode } from 'react'
import { programLabel, useMixerPoll } from '../lib/useProgramAngle'
import { useReplayApi, useReplayClient } from '../lib/replayV3/useReplayV3'
import type { ReplayStatus } from '../lib/replayApi'
import { useReplayView } from '../lib/replayV3/useReplayV3'
import { useData } from '../state/store'
import { useClipping } from '../replayPage/useClipping'
import { useMarks } from '../replayPage/useMarks'
import { ReplayPage } from '../replayPage/ReplayPage'

type Running = Extract<ReplayStatus, { running: true }>

/** A running replay: the new page when Strom serves replay API v3, otherwise the earlier operator screen (`legacy`). */
export function RunningReplay({ groupId, title, status, legacy }: { groupId: string; title: string; status: Running; legacy: ReactNode }) {
  const api = useReplayApi(status.stromUrl)
  if (!api) return <p className="muted">Connecting to the replay…</p>
  return api.version >= 2 ? <V3Page groupId={groupId} title={title} status={status} /> : <>{legacy}</>
}

function V3Page({ groupId, title, status }: { groupId: string; title: string; status: Running }) {
  const [mixer, setMixer] = useMixerPoll(groupId, status)
  const client = useReplayClient({ baseUrl: status.stromUrl, flowId: status.flowId, group: status.group })
  const view = useReplayView(client)
  // The camera selected now is the one on program; the sources run in the order of the group's members.
  const { groups } = useData()
  const program = mixer.program
  const members = groups.find((g) => g.id === groupId)?.members ?? []
  const clipping = useClipping(groupId, client, () => (program === null ? null : (members[program]?.streamId ?? null)), {
    view,
    camera: {
      indexOf: (streamId) => {
        const i = members.findIndex((m) => m.streamId === streamId)
        return i < 0 ? null : i
      },
      program,
      onProgram: (p) => setMixer({ ...mixer, program: p }),
    },
  })
  const marks = useMarks(groupId, client, view, clipping.gotoMark)
  return (
    <ReplayPage
      title={title}
      marks={marks}
      clipping={clipping}
      client={client}
      programUrl={status.programUrl}
      angle={programLabel(status, mixer)}
      angles={{ groupId, sources: status.sources, program: mixer.program, onProgram: (program) => setMixer({ ...mixer, program }) }}
    />
  )
}
