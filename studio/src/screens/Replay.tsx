import { useCallback, useEffect, useRef, useState } from 'react'
import { Page } from '../app/Page'
import { href } from '../app/router'
import { Pill } from '../components/Bits'
import { CameraReportList } from '../components/CameraReportList'
import { RunningReplay } from './RunningReplay'
import { replayStatus, type ReplayStatus } from '../lib/replayApi'
import { StartRefused, startReplay, type SetReport } from '../lib/replaySetsApi'
import { useData } from '../state/store'
import { selectorSummary } from './Groups'
import { toast } from '../replayPage/overlays'
import { change, WATCH_MS } from './replayWatch'
import { ownTakeActive } from '../lib/ownTake'
import type { Output } from '../model'
import type { PanelId } from '../replayPage/panelsLogic'

/** The id of the option that stands for a saved address no output on the Outputs page has. */
const SAVED_ADDRESS = 'saved-address'

/** Where a replay runs: choose the output and start it while it is stopped, then the replay page. */
export function Replay({ groupId, panel }: { groupId?: string; panel?: PanelId }) {
  const { sets, setsState, outputs } = useData()
  const set = groupId ? sets.find((g) => g.id === groupId) : undefined
  const title = set ? set.name : 'Replay'
  const id = set?.id ?? groupId ?? ''

  // The output the operator picked; null until they pick one, when the replay's saved output is shown.
  const [picked, setPicked] = useState<string | null>(null)
  const [status, setStatusRaw] = useState<ReplayStatus | null>(null)
  // Counts the changes this page made itself (a start, a stop, a restart): a poll that began before one is stale and is ignored.
  const own = useRef(0)
  const setStatus = (st: ReplayStatus | null) => {
    own.current++
    setStatusRaw(st)
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A start the backend refused: which cameras failed the check, and why.
  const [refused, setRefused] = useState<SetReport | null>(null)
  // Why the replay on screen is gone, when something other than this page ended it (as Open Live Studio says when its production is deactivated).
  const [lost, setLost] = useState<'stopped' | 'restarted' | null>(null)

  const running = status?.running === true ? status : null
  // A running replay shows the output it really sends to; otherwise the one chosen here.
  // The saved output of the replay: the saved output with that address, else the address itself as one more option.
  const savedUri = set?.outputUri?.trim() ?? ''
  const savedOutput = savedUri ? outputs.find((o) => o.uri.trim() === savedUri) : undefined
  const extra: Output | null = savedUri && !savedOutput ? { id: SAVED_ADDRESS, name: savedUri, uri: savedUri } : null
  const choices = extra ? [...outputs, extra] : outputs
  const outputId = picked ?? savedOutput?.id ?? extra?.id ?? ''
  const output = running?.srtUri ? (choices.find((o) => o.uri.trim() === running.srtUri) ?? choices.find((o) => o.id === outputId)) : choices.find((o) => o.id === outputId)

  const refresh = useCallback(async () => {
    if (!id) return
    try {
      setStatus(await replayStatus(id))
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [id])
  useEffect(() => {
    void refresh()
  }, [refresh])

  // Ask again now and then: a replay stopped or restarted elsewhere changes under this page. A failed ask says nothing about the replay.
  const shown = useRef<ReplayStatus | null>(null)
  shown.current = status
  useEffect(() => {
    if (!id) return
    let live = true
    const t = setInterval(() => {
      const began = own.current
      replayStatus(id).then(
        (next) => {
          if (!live || began !== own.current) return
          const what = change(shown.current, next)
          if (what === null) return
          shown.current = next
          setStatusRaw(next)
          setLost(what === 'stopped' ? 'stopped' : null)
          if (what === 'restarted') toast('The replay was restarted. The page is now on the new one.')
          if (what === 'taken' && !ownTakeActive()) toast('PGM and PRV were swapped by a Take from somewhere else.')
        },
        () => {},
      )
    }, WATCH_MS)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [id])

  const run = async (job: () => Promise<ReplayStatus>) => {
    setBusy(true)
    setError('')
    setRefused(null)
    setLost(null)
    try {
      setStatus(await job())
    } catch (e) {
      if (e instanceof StartRefused) setRefused(e.report)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const start = () => {
    if (!output) return void run(() => startReplay(id)) // no output: the replay is only on the replay page
    if (!output.uri.trim()) return setError(`${output.name} has no SRT address yet. Set one under Outputs.`)
    void run(() => startReplay(id, output.uri.trim()))
  }

  const setup = (
    <Page
      title={title}
      subtitle={set ? selectorSummary(set.selector) : undefined}
      actions={
        <>
          <a className="btn" href={href('groups')}>
            Back to replays
          </a>
        </>
      }
    >
      {running && error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!running && lost === 'stopped' && (
        <p className="notice" role="status">
          This replay was stopped: by someone else, or because it was restarted. Start it again below, or <a href={href('groups')}>go back to the replays</a>.
        </p>
      )}
      {/* Choosing an output and starting is only needed while the replay is stopped. */}
      {!running && (
      <section className="panel">
        <div className="card-head">
          <h2>Replay</h2>
          <Pill>Stopped</Pill>
        </div>
        <div className="form-row">
          <label className="field">
            <span>Send the program to</span>
            <select value={output?.id ?? ''} disabled={busy} onChange={(e) => setPicked(e.target.value)}>
              <option value="">No output</option>
              {choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.id === SAVED_ADDRESS ? o.uri : o.name}
                  {o.uri && o.id !== SAVED_ADDRESS ? ` (${o.uri})` : ''}
                </option>
              ))}
            </select>
          </label>
          <button className="primary" disabled={busy || !set} onClick={start}>
            {busy ? 'Starting…' : 'Start replay'}
          </button>
        </div>
        <p className="muted small">Starting finds the cameras in the store, checks them, and builds the replay (about 10 seconds). Nothing is sent until you start.</p>
        {!set && setsState.status === 'ok' && (
          <p className="notice">
            This replay doesn't exist. <a href={href('groups')}>Back to replays</a>
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {refused && <CameraReportList report={refused} />}
      </section>
      )}
      {running?.outdated && (
        <p className="notice">
          This replay was started with an older version of the desk, so it cannot be driven from here. Restart it
          {running.srtUri ? ` (it keeps sending to ${running.srtUri})` : ''}.{' '}
          <button className="link" disabled={busy || !running.srtUri} onClick={() => void run(() => startReplay(id, running.srtUri ?? ''))}>
            Restart replay
          </button>
        </p>
      )}
      {running && !running.outdated && (
        <p className="notice">
          This replay runs on a Strom that has only the first replay API, which the replay page cannot drive. Update Strom, or stop the replay on{' '}
          <a href={href(`groups/${id}`)}>the replay's screen</a> and start it again.
        </p>
      )}
    </Page>
  )

  // The replay page needs Strom's replay API v3; with the first API `setup` says so. Stop and Restart replay are in the page's header.
  if (running && !running.outdated) return <RunningReplay key={running.flowId} groupId={id} title={title} panel={panel} status={running} fallback={setup} onStatus={(st) => { setLost(null); setStatus(st) }} />
  return setup
}
