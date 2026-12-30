import { useEffect, useMemo, useRef, useState } from 'react'
import { go } from '../app/router'
import { graphicsApi } from '../lib/graphicsApi'
import { MAX_NAMED_STREAMS, neverTogether } from '../lib/productionTags'
import { StartRefused, problemLines, startReplay } from '../lib/replaySetsApi'
import { displayName, frameRate, groupStreams, isProgram } from '../lib/sourceGroups'
import { sourcesOf } from '../lib/sources'
import { actions, useData } from '../state/store'
import type { Graphic, ReplaySet, Selector } from '../model'

const isSrt = (v: string) => /^srt:\/\/\S+$/.test(v)
const clock = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const STEPS = ['Name', 'Sources', 'Output']

/** What an Edit changed, for the card of a running replay. */
export interface WizardResult {
  id: string
  sourcesOrOutputChanged: boolean
}

/**
 * The pop-up that makes and edits a replay: 1 Name, 2 Sources, 3 Output. New replay when `edit` is absent. A replay is
 * always saved as the streams picked, by id; an Edit whose ticks did not change keeps its selector (tags too).
 */
export function ReplayWizard({ edit, running = false, onClose, onSaved }: { edit?: ReplaySet; /** The replay being edited runs now: its graphics are locked. */ running?: boolean; onClose: () => void; onSaved?: (r: WizardResult) => void }) {
  const { store, outputs, connectionId } = useData()
  const editing = !!edit
  const groups = useMemo(() => groupStreams(store.streams.filter((s) => !isProgram(s))), [store.streams])
  const order = useMemo(() => groups.flatMap((g) => g.streams.map((s) => s.id)), [groups])
  const initial = useMemo(() => (edit ? sourcesOf(edit, store.streams).filter((s) => s.state !== 'missing').map((s) => s.flowId) : []), [edit, store.streams])
  const [step, setStep] = useState(editing ? 1 : 0)
  const [name, setName] = useState(edit?.name ?? '')
  const [picks, setPicks] = useState<Set<string>>(() => new Set(initial))
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [out, setOut] = useState(edit?.outputUri ?? '')
  const [dsk, setDsk] = useState({ dsk1: edit?.dsk1 ?? '', dsk2: edit?.dsk2 ?? '' })
  const [graphics, setGraphics] = useState<Graphic[] | null>(null)
  const [graphicsError, setGraphicsError] = useState('')
  const [busy, setBusy] = useState<'Saving…' | 'Starting…' | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  // Focus goes to the step's first field when it opens.
  useEffect(() => {
    body.current?.querySelector<HTMLElement>('input')?.focus()
  }, [step])

  // The list is read when the last step, which has the menus, opens.
  useEffect(() => {
    if (step !== 2) return
    let cancelled = false
    graphicsApi.list().then(
      (list) => !cancelled && (setGraphics(list), setGraphicsError('')),
      (e) => !cancelled && setGraphicsError(e instanceof Error ? e.message : String(e)),
    )
    return () => {
      cancelled = true
    }
  }, [step])

  const q = query.trim().toLowerCase()
  const shown = groups
    .filter((g) => !filter || g.key === filter)
    .map((g) => ({ g, rows: g.streams.filter((s) => !q || displayName(s, g).toLowerCase().includes(q) || g.name.toLowerCase().includes(q)) }))
    .filter((x) => x.rows.length > 0)
  const picked = store.streams.filter((s) => picks.has(s.id))
  const tooMany = picks.size > MAX_NAMED_STREAMS
  const noOverlap = !tooMany && neverTogether(picked)
  const stepsError = tooMany ? `A replay has at most ${MAX_NAMED_STREAMS} sources.` : noOverlap ? 'These were not recorded at the same time.' : ''
  const uri = out.trim()
  const badUri = uri !== '' && !isSrt(uri)
  const tagged = edit?.selector.kind === 'tags' ? edit.selector.tags : null

  const toggle = (id: string, on: boolean) => setPicks((p) => new Set(on ? [...p, id] : [...p].filter((x) => x !== id)))
  const setMany = (ids: string[], on: boolean) => setPicks((p) => (on ? new Set([...p, ...ids]) : new Set([...p].filter((x) => !ids.includes(x)))))

  const canGo = (i: number) => (editing ? true : i < step)
  const nextDisabled = step === 0 ? editing && !name.trim() : step === 1 ? picks.size === 0 || stepsError !== '' : badUri || busy !== null
  const finish = editing ? 'Save' : name.trim() ? 'Create replay' : 'Start replay'

  const run = async () => {
    setProblems([])
    const ids = order.filter((id) => picks.has(id))
    try {
      if (edit) {
        setBusy('Saving…')
        const same = ids.length === initial.length && ids.every((id) => initial.includes(id))
        const patch: { name?: string; selector?: Selector; outputUri?: string | null; dsk1?: string | null; dsk2?: string | null } = {}
        if (name.trim() !== edit.name) patch.name = name.trim()
        if (!same) patch.selector = { kind: 'endpoints', flowIds: ids }
        if (uri !== (edit.outputUri ?? '')) patch.outputUri = uri || null
        if (!running) {
          for (const k of ['dsk1', 'dsk2'] as const) if (dsk[k] !== (edit[k] ?? '')) patch[k] = dsk[k] || null
        }
        if (Object.keys(patch).length > 0) await actions.updateSet(edit.id, patch)
        onSaved?.({ id: edit.id, sourcesOrOutputChanged: patch.selector !== undefined || patch.outputUri !== undefined })
        return onClose()
      }
      const selector: Selector = { kind: 'endpoints', flowIds: ids }
      // Passed only when a graphic is chosen.
      const chosen = dsk.dsk1 || dsk.dsk2 ? ([{ ...(dsk.dsk1 ? { dsk1: dsk.dsk1 } : {}), ...(dsk.dsk2 ? { dsk2: dsk.dsk2 } : {}) }] as const) : ([] as const)
      if (name.trim()) {
        setBusy('Saving…')
        await actions.createSet(name.trim(), selector, true, connectionId, uri || undefined, ...chosen)
        return onClose()
      }
      setBusy('Starting…')
      const id = await actions.createSet(`Replay ${clock(new Date())}`, selector, false, connectionId, uri || undefined, ...chosen)
      await startReplay(id, uri || undefined)
      onClose()
      go(`replay/${id}`)
    } catch (e) {
      setProblems(e instanceof StartRefused ? problemLines(e.report) : [e instanceof Error ? e.message : String(e)])
      setBusy(null)
    }
  }

  const onNext = () => (step < 2 ? setStep(step + 1) : void run())
  return (
    <div className="wz-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="wz" role="dialog" aria-modal="true" aria-label={editing ? 'Edit replay' : 'New replay'}>
        <div className="wz-head">
          <h2>{editing ? 'Edit replay' : 'New replay'}</h2>
          <div className="wz-steps">
            {STEPS.map((t, i) => (
              <button key={t} type="button" className={`wz-step${i === step ? ' on' : i < step ? ' done' : ''}`} aria-current={i === step ? 'step' : undefined} disabled={!canGo(i) || i === step} onClick={() => setStep(i)}>
                {i + 1}. {t}
              </button>
            ))}
          </div>
        </div>
        <div className="wz-body" ref={body}>
          {step === 0 && (
            <>
              <label className="field">
                <span>{editing ? 'Name' : 'Name (optional)'}</span>
                <input type="text" value={name} placeholder="Saturday match" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !nextDisabled && setStep(1)} />
              </label>
              {!editing && <p className="muted small">Without a name, the replay runs once and is not saved.</p>}
            </>
          )}
          {step === 1 && (
            <>
              <input type="search" aria-label="Find a source" placeholder="Find a source" value={query} onChange={(e) => setQuery(e.target.value)} />
              {tagged && <p className="muted small">Picked by tags: {tagged.join(', ')}</p>}
              <div className="wz-pills">
                <button type="button" className={`wz-pill${filter === '' ? ' on' : ''}`} onClick={() => setFilter('')}>
                  All
                </button>
                {groups.map((g) => (
                  <button key={g.key} type="button" className={`wz-pill${filter === g.key ? ' on' : ''}`} onClick={() => setFilter(g.key)}>
                    {g.name}
                  </button>
                ))}
              </div>
              {shown.length === 0 && <p className="muted">No source matches.</p>}
              {shown.map(({ g, rows }) => {
                const ids = rows.map((s) => s.id)
                const all = ids.every((id) => picks.has(id))
                return (
                  <div key={g.key}>
                    <div className="wz-group">
                      <span>{g.name}</span>
                      <button type="button" className="link small" onClick={() => setMany(ids, !all)}>
                        {all ? 'Clear' : 'Add all'}
                      </button>
                    </div>
                    {rows.map((s) => (
                      <label key={s.id} className="wz-row">
                        <input type="checkbox" checked={picks.has(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
                        <span>{displayName(s, g)}</span>
                        <span className="muted small">{s.endedAt === null ? frameRate(s) : 'No signal'}</span>
                      </label>
                    ))}
                  </div>
                )
              })}
            </>
          )}
          {step === 2 && (
            <>
              <label className="field">
                <span>Output (optional)</span>
                <input type="text" className="mono" value={out} placeholder="srt://…" onChange={(e) => setOut(e.target.value)} />
              </label>
              <div className="wz-pills">
                {outputs
                  .filter((o) => isSrt(o.uri.trim()))
                  .map((o) => (
                    <button key={o.id} type="button" className={`wz-pill${uri === o.uri.trim() ? ' on' : ''}`} title={o.uri.trim()} onClick={() => setOut(o.uri.trim())}>
                      {o.name}
                    </button>
                  ))}
              </div>
              {badUri && <p className="wz-warn">Use an address starting with srt://</p>}
              {(['dsk1', 'dsk2'] as const).map((k, i) => (
                <label key={k} className="field">
                  <span>DSK {i + 1}</span>
                  <select value={dsk[k]} disabled={running} onChange={(e) => setDsk((d) => ({ ...d, [k]: e.target.value }))}>
                    <option value="">None</option>
                    {/* The saved choice stays shown while the list is not read. */}
                    {dsk[k] && !graphics?.some((g) => g.id === dsk[k]) && <option value={dsk[k]}>{dsk[k]}</option>}
                    {graphics?.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              {running && <p className="muted small">The graphics are locked while the replay runs. Stop the replay to change them.</p>}
              {graphicsError && <p className="wz-warn">The graphics could not be read: {graphicsError}</p>}
            </>
          )}
        </div>
        {step === 1 && stepsError && <p className="wz-warn wz-foot-note">{stepsError}</p>}
        {step === 2 && problems.length > 0 && (
          <ul className="wz-foot-note error" role="alert">
            {problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        )}
        <div className="wz-foot">
          {step === 1 && <span className="muted small">{picks.size} selected</span>}
          <span className="spacer" />
          {step === 0 && !editing ? <button onClick={onClose}>Cancel</button> : <button disabled={step === 0} onClick={() => setStep(step - 1)}>
              Back
            </button>}
          <button className="primary" disabled={nextDisabled} onClick={onNext}>
            {step < 2 ? 'Next' : (busy ?? finish)}
          </button>
        </div>
      </div>
    </div>
  )
}
