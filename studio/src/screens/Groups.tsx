import { useCallback, useEffect, useRef, useState } from 'react'
import { Empty, Page } from '../app/Page'
import { go, href } from '../app/router'
import { Icon } from '../app/icons'
import { Pill } from '../components/Bits'
import { runningReplays, stopReplay } from '../lib/replayApi'
import { actions, useData } from '../state/store'
import type { Selector } from '../model'

/** One line saying where a replay's cameras come from. */
export function selectorSummary(s: Selector): string {
  if (s.kind === 'tags') return `Streams tagged ${s.tags.join(' and ')}`
  return `${s.flowIds.length} named stream${s.flowIds.length === 1 ? '' : 's'}`
}

/** The home screen: the replays the operator can open (ADR-0006). A replay finds its cameras in the store each time it starts. */
const POLL_MS = 5000

export function Groups() {
  const { sets, setsState } = useData()
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [error, setError] = useState('')
  // Which replays run on Strom, read in one call. A poll that began before this page changed something itself (a stop) is stale and ignored.
  const [running, setRunning] = useState<Set<string>>(new Set())
  const [stopping, setStopping] = useState<string | null>(null) // a set id, or 'all'
  const [confirmStop, setConfirmStop] = useState<string | null>(null) // a set id, or 'all'
  const own = useRef(0)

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

  return (
    <Page
      title="Replays"
      subtitle="A replay finds its cameras in the store each time it starts: from an Open Live production, a tag, or streams you name."
      actions={
        <>
          {runningIds.length > 0 &&
            (confirmStop === 'all' ? (
              <span className="confirm">
                Stop {runningIds.length} running replay{runningIds.length === 1 ? '' : 's'}? Their outputs end.
                <button className="danger" onClick={() => void stop(runningIds, 'all')}>
                  Stop all
                </button>
                <button onClick={() => setConfirmStop(null)}>Keep</button>
              </span>
            ) : (
              <button disabled={stopping !== null} onClick={() => setConfirmStop('all')}>
                {stopping === 'all' ? 'Stopping…' : `Stop all running (${runningIds.length})`}
              </button>
            ))}
          <a className="btn primary" href={href('groups/new')}>
            <Icon name="plus" size={16} /> New replay
          </a>
        </>
      }
    >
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
        <Empty title="Make your first replay" action={<a className="btn primary" href={href('groups/new')}>New replay</a>}>
          Pick an Open Live production, a tag or some streams. The replay keeps working when the production is restarted.
        </Empty>
      ) : (
        <div className="cards">
          {listed.map((g) => (
            <article key={g.id} className="card">
              <div className="card-head">
                <h2>{g.name}</h2>
                {running.has(g.id) && <Pill tone="ok">Running</Pill>}
                {g.saved === false && <Pill>Not saved</Pill>}
              </div>
              <p className="muted">{selectorSummary(g.selector)}</p>
              <div className="btn-row">
                <button className="primary" onClick={() => go(`replay/${g.id}`)}>
                  <Icon name="play" size={14} fill /> Open replay
                </button>
                <a className="btn" href={href(`groups/${g.id}`)}>
                  Edit
                </a>
                {running.has(g.id) &&
                  (confirmStop === g.id ? (
                    <span className="confirm">
                      Stop this replay? Its output ends.
                      <button className="danger" onClick={() => void stop([g.id], g.id)}>
                        Stop replay
                      </button>
                      <button onClick={() => setConfirmStop(null)}>Keep</button>
                    </span>
                  ) : (
                    <button disabled={stopping !== null} onClick={() => setConfirmStop(g.id)}>
                      {stopping === g.id ? 'Stopping…' : 'Stop replay'}
                    </button>
                  ))}
                {confirmDelete === g.id ? (
                  <span className="confirm">
                    Delete this replay? The recordings stay.
                    <button
                      className="danger"
                      onClick={() => {
                        actions.deleteSet(g.id).then(
                          () => setConfirmDelete(null),
                          (e) => {
                            setError(e instanceof Error ? e.message : String(e))
                            setConfirmDelete(null)
                          },
                        )
                      }}
                    >
                      Delete replay
                    </button>
                    <button onClick={() => setConfirmDelete(null)}>Keep</button>
                  </span>
                ) : (
                  <button className="ghost" aria-label={`Delete ${g.name}`} onClick={() => setConfirmDelete(g.id)}>
                    <Icon name="trash" size={16} />
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </Page>
  )
}
