import { useEffect, useMemo, useState } from 'react'
import { Page } from '../app/Page'
import { go, href } from '../app/router'
import { CameraReportList } from '../components/CameraReportList'
import { replaySetsApi, type Production, type SetReport } from '../lib/replaySetsApi'
import { actions, useData } from '../state/store'
import type { Selector } from '../model'

type Kind = Selector['kind']

const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: 'production', label: 'An Open Live production', hint: 'The cameras Open Live recorded for a production. Restarting the production does not break the replay.' },
  { kind: 'tag', label: 'A tag', hint: 'Every stream in the store that carries one tag, for example replay_group=Cup final.' },
  { kind: 'endpoints', label: 'Streams by id', hint: 'TAMS flows named one by one, one id per line.' },
]

/** Make a replay: say where its cameras come from, see what the store holds for it, and save it (ADR-0006). */
export function NewReplay() {
  const { store } = useData()
  const [kind, setKind] = useState<Kind>('production')
  const [name, setName] = useState('')
  const [productions, setProductions] = useState<Production[] | null>(null)
  const [productionsError, setProductionsError] = useState('')
  const [productionId, setProductionId] = useState('')
  const [tag, setTag] = useState('')
  const [flowIds, setFlowIds] = useState('')
  const [report, setReport] = useState<SetReport | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (kind !== 'production' || productions !== null) return
    let cancelled = false
    replaySetsApi.productions().then(
      (list) => !cancelled && setProductions(list),
      (e) => !cancelled && (setProductions([]), setProductionsError(e instanceof Error ? e.message : String(e))),
    )
    return () => {
      cancelled = true
    }
  }, [kind, productions])

  const tagOptions = useMemo(() => [...new Set(store.streams.flatMap((s) => Object.entries(s.tags).map(([k, v]) => `${k}=${v}`)))].sort(), [store.streams])

  const selector = useMemo((): Selector | null => {
    if (kind === 'production') return productionId ? { kind, productionId } : null
    if (kind === 'tag') return /^[^=\s,]+=[^,]+$/.test(tag.trim()) ? { kind, tag: tag.trim() } : null
    const ids = flowIds.split(/[\s,]+/).filter(Boolean)
    return ids.length > 0 ? { kind, flowIds: ids } : null
  }, [kind, productionId, tag, flowIds])

  // What was found belongs to the selector that found it: a new selector starts over.
  useEffect(() => {
    setReport(null)
    setError('')
  }, [selector])

  const find = async () => {
    if (!selector) return
    setChecking(true)
    setError('')
    try {
      setReport(await replaySetsApi.tryOut(selector))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setChecking(false)
    }
  }

  const create = async () => {
    if (!selector) return
    const finalName = (name.trim() || (selector.kind === 'production' ? productions?.find((p) => p.id === selector.productionId)?.name : '') || '').trim()
    if (!finalName) return setError('Give the replay a name.')
    setSaving(true)
    setError('')
    try {
      go(`groups/${await actions.createSet(finalName, selector)}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setSaving(false)
    }
  }

  const current = KINDS.find((k) => k.kind === kind)!
  return (
    <Page
      title="New replay"
      subtitle="Say where the cameras come from. The replay finds them again each time it starts, so a restarted production does not break it."
      actions={<a className="btn" href={href('groups')}>Back to replays</a>}
    >
      <section className="panel">
        <div className="form-row">
          <label className="field">
            <span>Cameras come from</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              {KINDS.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          {kind === 'production' && (
            <label className="field">
              <span>Production</span>
              <select value={productionId} onChange={(e) => setProductionId(e.target.value)} disabled={productions === null}>
                <option value="">{productions === null ? 'Reading Open Live…' : productions.length === 0 ? 'No productions' : 'Choose a production…'}</option>
                {(productions ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.status})
                  </option>
                ))}
              </select>
            </label>
          )}
          {kind === 'tag' && (
            <label className="field">
              <span>Tag</span>
              <input type="text" list="tag-options" value={tag} placeholder="replay_group=Cup final" onChange={(e) => setTag(e.target.value)} />
              <datalist id="tag-options">
                {tagOptions.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </label>
          )}
        </div>
        {kind === 'endpoints' && (
          <label className="field">
            <span>TAMS flow ids, one per line</span>
            <textarea rows={4} value={flowIds} onChange={(e) => setFlowIds(e.target.value)} />
          </label>
        )}
        <p className="muted small">{current.hint}</p>
        {kind === 'production' && productionsError && (
          <p className="notice" role="alert">
            Open Live could not be read: {productionsError}
          </p>
        )}
        <div className="btn-row">
          <button disabled={!selector || checking} onClick={() => void find()}>
            {checking ? 'Looking…' : 'Find cameras'}
          </button>
        </div>
        {report && <CameraReportList report={report} />}
      </section>

      <section className="panel">
        <div className="form-row">
          <label className="field">
            <span>Name</span>
            <input type="text" value={name} placeholder="Cup final" onChange={(e) => setName(e.target.value)} />
          </label>
          <button className="primary" disabled={!selector || saving} onClick={() => void create()}>
            {saving ? 'Saving…' : 'Create replay'}
          </button>
        </div>
        {report && !report.ok && <p className="muted small">The replay can be saved, but it will not start until every camera above passes.</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>
    </Page>
  )
}
