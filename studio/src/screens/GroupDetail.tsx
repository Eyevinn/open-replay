import { useCallback, useEffect, useState } from 'react'
import { Empty, Page } from '../app/Page'
import { go, href } from '../app/router'
import { Icon } from '../app/icons'
import { Pill } from '../components/Bits'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { replayStatus, stopReplay } from '../lib/replayApi'
import { replaySetsApi, type CameraReport, type SetReport } from '../lib/replaySetsApi'
import { actions, useData } from '../state/store'
import { selectorSummary } from './Groups'

/** One camera of a replay: what the store holds for it now, and the label and offset the operator gave it. */
function CameraRow({ setId, camera, label, offsetMs }: { setId: string; camera: CameraReport; label: string; offsetMs: number }) {
  const [name, setName] = useState(label)
  const [offset, setOffset] = useState(String(offsetMs))
  const [error, setError] = useState('')
  const save = (edit: { label?: string; offsetMs?: number }) => actions.editCamera(setId, camera.key, edit).then(() => setError(''), (e) => setError(e instanceof Error ? e.message : String(e)))
  return (
    <tr>
      <td className="muted">{camera.key}</td>
      <td>
        <input aria-label={`Label for ${camera.label}`} type="text" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== label && void save({ label: name.trim() })} />
      </td>
      <td>
        <input
          aria-label={`Offset in milliseconds for ${camera.label}`}
          className="offset"
          type="text"
          inputMode="numeric"
          value={offset}
          onChange={(e) => setOffset(e.target.value)}
          onBlur={() => {
            if (!/^-?\d+$/.test(offset.trim())) return setError('The offset must be whole milliseconds, for example -40.')
            if (Number(offset) !== offsetMs) void save({ offsetMs: Number(offset) })
          }}
        />
      </td>
      <td className="muted">{camera.width && camera.height ? `${camera.width}×${camera.height}` : ''}</td>
      <td>
        {camera.ok ? (
          <>
            <Pill tone="ok">OK</Pill>
            {camera.stale && <Pill tone="warn">Stopped?</Pill>}
          </>
        ) : (
          <>
            <Pill tone="bad">Failed</Pill> <span className="muted">{camera.message ?? camera.reason}</span>
          </>
        )}
        {error && (
          <span className="error" role="alert">
            {' '}
            {error}
          </span>
        )}
      </td>
    </tr>
  )
}

/** A replay: its name, where its cameras come from, what the store holds for each camera now, and Stop replay. */
export function GroupDetail({ id }: { id: string }) {
  const { sets, setsState, outputs } = useData()
  const set = sets.find((g) => g.id === id)
  const [report, setReport] = useState<SetReport | null>(null)
  const [reportError, setReportError] = useState('')
  const [checking, setChecking] = useState(false)
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState('')
  // Stopping a replay ends the program feed to its output. The replay page has its own Stop replay (#38).
  const [srtUri, setSrtUri] = useState<string | null | undefined>(undefined) // undefined: not running
  const [unknown, setUnknown] = useState(false) // the status call failed: a broken replay is when Stop is needed
  const [confirming, setConfirming] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState('')

  useEffect(() => setName(set?.name ?? ''), [set?.name])

  const check = useCallback(async () => {
    setChecking(true)
    setReportError('')
    try {
      setReport(await replaySetsApi.check(id))
    } catch (e) {
      setReport(null)
      setReportError(e instanceof Error ? e.message : String(e))
    } finally {
      setChecking(false)
    }
  }, [id])
  const exists = set !== undefined
  useEffect(() => {
    if (exists) void check()
  }, [exists, check])

  useEffect(() => {
    let cancelled = false
    replayStatus(id)
      .then((st) => {
        if (cancelled) return
        setUnknown(false)
        setSrtUri(st.running ? (st.srtUri ?? null) : undefined)
      })
      .catch(() => {
        if (cancelled) return
        setUnknown(true)
        setSrtUri(undefined)
      })
    return () => {
      cancelled = true
    }
  }, [id])

  if (!set) {
    return (
      <Page title="Replay">
        {setsState.status === 'loading' ? (
          <p className="muted">Reading the replays…</p>
        ) : (
          <Empty title="This replay doesn't exist" action={<a className="btn" href={href('groups')}>Back to replays</a>}>
            It may have been deleted.
          </Empty>
        )}
      </Page>
    )
  }

  const outputName = outputs.find((o) => o.uri.trim() === srtUri)?.name ?? 'its output'
  const stop = async () => {
    setStopping(true)
    setStopError('')
    try {
      await stopReplay(set.id)
      setSrtUri(undefined)
      setUnknown(false)
      setConfirming(false)
    } catch (e) {
      setStopError(e instanceof Error ? e.message : String(e))
      setConfirming(false)
    } finally {
      setStopping(false)
    }
  }

  return (
    <Page
      title={set.name}
      subtitle={selectorSummary(set.selector)}
      actions={
        <>
          <a className="btn" href={href('groups')}>
            Back to replays
          </a>
          <button className="primary" onClick={() => go(`replay/${set.id}`)}>
            <Icon name="play" size={14} fill /> Open replay
          </button>
        </>
      }
    >
      <section className="panel">
        <label className="field">
          <span>Name</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name.trim() !== set.name && actions.renameSet(set.id, name.trim()).then(() => setNameError(''), (e) => setNameError(e instanceof Error ? e.message : String(e)))}
          />
        </label>
        {nameError && (
          <p className="error" role="alert">
            {nameError}
          </p>
        )}
        <p className="muted small">The cameras are found in the store each time the replay starts. You cannot change where they come from: make a new replay for that.</p>
      </section>

      <section className="panel">
        <div className="card-head">
          <h2>Cameras</h2>
          <button disabled={checking} onClick={() => void check()}>
            {checking ? 'Checking…' : 'Check again'}
          </button>
        </div>
        {reportError && (
          <p className="notice" role="alert">
            The store could not be checked: {reportError}
          </p>
        )}
        {report?.problems.map((p) => (
          <p key={p} className="notice" role="alert">
            {p}
          </p>
        ))}
        {report && report.cameras.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>Camera</th>
                <th>Name</th>
                <th>Offset (ms)</th>
                <th>Size</th>
                <th>Check</th>
              </tr>
            </thead>
            <tbody>
              {report.cameras.map((c) => (
                <CameraRow key={c.flowId} setId={set.id} camera={c} label={set.cameras[c.key]?.label ?? c.label} offsetMs={set.cameras[c.key]?.offsetMs ?? 0} />
              ))}
            </tbody>
          </table>
        )}
        {report && !report.ok && <p className="muted small">The replay will not start until every camera passes.</p>}
        <p className="muted small">Offsets are kept here but not yet sent to Strom.</p>
      </section>

      <div className="footer-note">
        <div className="btn-row">
          {(srtUri !== undefined || unknown) && (
            <button className="danger" onClick={() => setConfirming(true)}>
              Stop replay
            </button>
          )}
          {unknown && <span className="muted" role="status">The state of the replay is unknown: its status could not be read.</span>}
        </div>
        {stopError && (
          <p className="error" role="alert">
            {stopError}
          </p>
        )}
      </div>
      {confirming && (
        <ConfirmDialog
          text={`Stop the replay for ${set.name}? The program output to ${outputName} stops.`}
          confirmLabel="Stop replay"
          busy={stopping}
          onConfirm={() => void stop()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </Page>
  )
}
