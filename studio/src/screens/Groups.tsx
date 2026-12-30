import { useCallback, useEffect, useRef, useState } from 'react'
import { Empty, Page } from '../app/Page'
import { go, href } from '../app/router'
import { Icon } from '../app/icons'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { ReplayWizard } from '../components/ReplayWizard'
import { runningReplays, stopReplay } from '../lib/replayApi'
import { actions, useData } from '../state/store'
import { StartRefused, problemLines, startReplay } from '../lib/replaySetsApi'
import { sourcesOf } from '../lib/sources'
import type { ReplaySet, Selector } from '../model'

/** One line saying where a replay's cameras come from. */
export function selectorSummary(s: Selector): string {
  if (s.kind === 'tags') return `Sources tagged ${s.tags.join(' and ')}`
  return `${s.flowIds.length} named source${s.flowIds.length === 1 ? '' : 's'}`
}

/** The home screen: the replays the operator can open (ADR-0006). A replay finds its cameras in the store each time it starts. */
const POLL_MS = 5000

/** `openNew`: the address `#/groups/new` was followed; the wizard opens and the address becomes `#/groups`. */
export function Groups({ openNew = false }: { openNew?: boolean }) {
  const { sets, setsState, store, outputs, connections, connectionId } = useData()
  const streams = store.streams
  const [confirmDelete, setConfirmDelete] = useState<ReplaySet | null>(null)
  const [starting, setStarting] = useState<string | null>(null)
  // The reasons a start was refused, for the card it was started from.
  const [refused, setRefused] = useState<{ id: string; lines: string[] } | null>(null)
  const [error, setError] = useState('')
  // Which replays run on Strom, read in one call. A poll that began before this page changed something itself (a stop) is stale and ignored.
  const [running, setRunning] = useState<Set<string>>(new Set())
  const [stopping, setStopping] = useState<string | null>(null) // a set id, or 'all'
  const [confirmStop, setConfirmStop] = useState<string | null>(null) // a set id, or 'all'
  const own = useRef(0)
  // The wizard: absent, a new replay, or the replay being edited. A running replay whose sources or output were edited keeps the old ones until it starts again.
  const [wizard, setWizard] = useState<'new' | ReplaySet | null>(openNew ? 'new' : null)
  const [pending, setPending] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (openNew) window.location.replace(href('groups'))
  }, [openNew])
  useEffect(() => {
    setPending((p) => (p.size === 0 || [...p].every((id) => running.has(id)) ? p : new Set([...p].filter((id) => running.has(id)))))
  }, [running])

  useEffect(() => {
    let live = true
    const look = () => {
      const seen = own.current
      runningReplays().then(
        (groups) => live && seen === own.current && setRunning(new Set(groups)),
        () => undefined, // Strom may be out of reach: keep what was shown
      )
    }
    look()
    const t = setInterval(look, POLL_MS)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])

  const stop = useCallback(async (ids: string[], which: string) => {
    setStopping(which)
    setConfirmStop(null)
    setError('')
    own.current += 1
    const failed: string[] = []
    for (const id of ids) {
      try {
        await stopReplay(id)
        setRunning((r) => new Set([...r].filter((x) => x !== id)))
      } catch (e) {
        failed.push(e instanceof Error ? e.message : String(e))
      }
    }
    own.current += 1
    if (failed.length > 0) setError(`Could not stop ${failed.length} replay${failed.length === 1 ? '' : 's'}: ${failed[0]}`)
    setStopping(null)
  }, [])

  // A replay made only to be run now is not kept, but while it runs it is listed, so it can be stopped from here.
  const listed = sets.filter((g) => g.saved !== false || running.has(g.id))
  const runningIds = listed.filter((g) => running.has(g.id)).map((g) => g.id)
  // Running replays first, then the rest in the API's order.
  const ordered = [...listed.filter((g) => running.has(g.id)), ...listed.filter((g) => !running.has(g.id))]

  // A running replay is opened as it is; a stopped one is started with its saved output first (about 10 seconds).
  const open = async (g: ReplaySet) => {
    setRefused(null)
    if (running.has(g.id)) return go(`replay/${g.id}`)
    setStarting(g.id)
    try {
      await startReplay(g.id, g.outputUri)
      go(`replay/${g.id}`)
    } catch (e) {
      const reasons = e instanceof StartRefused ? problemLines(e.report) : []
      setRefused({ id: g.id, lines: reasons.length > 0 ? reasons : [e instanceof Error ? e.message : String(e)] })
    } finally {
      setStarting(null)
    }
  }

  return (
    <Page
      title="Replays"
      actions={
        <>
          {runningIds.length > 0 && (
            <button
              className={confirmStop === 'all' ? 'on' : undefined}
              aria-pressed={confirmStop === 'all'}
              disabled={stopping !== null}
              onClick={() => setConfirmStop(confirmStop === 'all' ? null : 'all')}
            >
              {stopping === 'all' ? 'Stopping…' : `Stop all running (${runningIds.length})`}
            </button>
          )}
          <button className="primary" onClick={() => setWizard('new')}>
            <Icon name="plus" size={16} /> New replay
          </button>
        </>
      }
    >
      {runningIds.length > 0 && confirmStop === 'all' && (
        <div className="confirm-row" role="group" aria-label="Stop all question">
          <span className="confirm-text">
            Stop {runningIds.length} running replay{runningIds.length === 1 ? '' : 's'}? Their outputs end.
          </span>
          <span className="confirm-btns">
            <button className="danger" onClick={() => void stop(runningIds, 'all')}>
              Stop all
            </button>
            <button onClick={() => setConfirmStop(null)}>Keep</button>
          </span>
        </div>
      )}
      {setsState.status === 'error' && (
        <p className="notice" role="alert">
          The replays could not be read: {setsState.error}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {listed.length === 0 && setsState.status === 'ok' ? (
        <Empty
          title="No replays yet"
          action={
            <button className="primary" onClick={() => setWizard('new')}>
              + New replay
            </button>
          }
        >
          Make one to start replaying.
        </Empty>
      ) : (
        <div className="cards">
          {ordered.map((g) => {
            const isRunning = running.has(g.id)
            const sources = sourcesOf(g, streams)
            const otherStore = connectionId !== '' && (g.connectionId ?? 'default') !== connectionId
            const unread = !otherStore && streams.length === 0 && store.status !== 'ok'
            const none = !otherStore && !unread && !sources.some((s) => s.state !== 'missing')
            const out = g.outputUri ? outputs.find((o) => o.uri.trim() === g.outputUri) : undefined
            const problems = refused?.id === g.id ? refused.lines : []
            return (
              <article key={g.id} className="card replay-card">
                <div className="card-head">
                  <h2>{g.name}</h2>
                  {g.saved === false && <span className="muted small">Not saved</span>}
                  {isRunning && (
                    <span className="run-status">
                      <i className="lamp on" aria-hidden="true" />
                      Running
                    </span>
                  )}
                </div>
                <div className="srcs">
                  {otherStore ? (
                    <div className="src dim">Sources on {connections.find((c) => c.id === (g.connectionId ?? 'default'))?.name ?? g.connectionId ?? 'another store'}</div>
                  ) : unread ? (
                    <div className="src dim">Reading the store…</div>
                  ) : (
                    <>
                      {none && <div className="src none">No sources found</div>}
                      {sources.map((s) => (
                        <div key={s.flowId} className="src">
                          <i className={`lamp${s.state === 'live' ? ' on' : ''}`} aria-hidden="true" />
                          <span className="src-name">{s.name}</span>
                          <span className={`src-rate${s.odd ? ' odd' : ''}`}>{s.state === 'live' ? s.rate : s.state === 'missing' ? 'Not found' : 'No signal'}</span>
                        </div>
                      ))}
                    </>
                  )}
                </div>
                <div className="out-line">
                  Output:{' '}
                  {out ? (
                    <b title={g.outputUri}>{out.name}</b>
                  ) : g.outputUri ? (
                    <b className="mono" title={g.outputUri}>
                      {g.outputUri}
                    </b>
                  ) : (
                    'None'
                  )}
                </div>
                {isRunning && pending.has(g.id) && <p className="note-line">Changes apply the next time it starts.</p>}
                <div className="card-acts">
                  <button className="primary" disabled={none || starting !== null} onClick={() => void open(g)}>
                    {starting === g.id ? (
                      'Starting…'
                    ) : (
                      <>
                        <Icon name="play" size={14} fill /> Open replay
                      </>
                    )}
                  </button>
                  <button onClick={() => setWizard(g)}>Edit</button>
                  {isRunning && (
                    <button
                      className={confirmStop === g.id ? 'on' : undefined}
                      aria-pressed={confirmStop === g.id}
                      disabled={stopping !== null}
                      onClick={() => setConfirmStop(confirmStop === g.id ? null : g.id)}
                    >
                      {stopping === g.id ? 'Stopping…' : 'Stop replay'}
                    </button>
                  )}
                  <span className="spacer" />
                  <button className="ghost" aria-label={`Delete ${g.name}`} onClick={() => setConfirmDelete(g)}>
                    <Icon name="trash" size={16} />
                  </button>
                </div>
                {isRunning && confirmStop === g.id && (
                  <div className="confirm-row" role="group" aria-label="Stop replay question">
                    <span className="confirm-text">Stop this replay? Its output ends.</span>
                    <span className="confirm-btns">
                      <button className="danger" onClick={() => void stop([g.id], g.id)}>
                        Stop replay
                      </button>
                      <button onClick={() => setConfirmStop(null)}>Keep</button>
                    </span>
                  </div>
                )}
                {problems.length > 0 && (
                  <ul className="card-problems" role="alert">
                    {problems.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                )}
              </article>
            )
          })}
        </div>
      )}
      {wizard && (
        <ReplayWizard
          edit={wizard === 'new' ? undefined : wizard}
          running={wizard !== 'new' && running.has(wizard.id)}
          onClose={() => setWizard(null)}
          onSaved={(r) => r.sourcesOrOutputChanged && running.has(r.id) && setPending((p) => new Set([...p, r.id]))}
        />
      )}
      {confirmDelete && (
        <ConfirmDialog
          text={`Delete ${confirmDelete.name}? The recordings stay.`}
          confirmLabel="Delete replay"
          cancelLabel="Keep"
          onConfirm={() => {
            const id = confirmDelete.id
            setConfirmDelete(null)
            setRefused(null)
            // The API stops a running replay before it deletes it. A poll that began before this is stale.
            own.current += 1
            actions.deleteSet(id).then(
              () => setRunning((r) => (r.has(id) ? new Set([...r].filter((x) => x !== id)) : r)),
              (e) => setRefused({ id, lines: [e instanceof Error ? e.message : String(e)] }), // nothing was deleted: the card stays and shows why
            )
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </Page>
  )
}
