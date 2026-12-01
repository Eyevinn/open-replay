import { useEffect, useMemo, useState } from 'react'
import { Page } from '../app/Page'
import { go, href } from '../app/router'
import { CameraReportList } from '../components/CameraReportList'
import { takeReplayPrefill } from '../lib/productionTags'
import { replaySetsApi, type SetReport } from '../lib/replaySetsApi'
import { actions, useData } from '../state/store'
import type { Selector } from '../model'

type Kind = Selector['kind']

const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: 'tags', label: 'Tags', hint: 'Every stream in the store that carries all of the tags, one key=value per line, at most four. For an Open Live production, copy the two tags from its Replay capture panel: openlive-production=<id> and openlive-role=iso. A restarted production does not break the replay as long as its streams keep the tags.' },
  { kind: 'endpoints', label: 'Streams by id', hint: 'TAMS flows named one by one, one id per line.' },
]

/** Make a replay: say where its cameras come from, see what the store holds for it, and save it (ADR-0006). */
export function NewReplay() {
  const { store } = useData()
  const [kind, setKind] = useState<Kind>('tags')
  const [name, setName] = useState('')
  const [tagText, setTagText] = useState(() => takeReplayPrefill()?.join('\n') ?? '')
  const [flowIds, setFlowIds] = useState('')
  const [report, setReport] = useState<SetReport | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const tagOptions = useMemo(() => [...new Set(store.streams.flatMap((s) => Object.entries(s.tags).map(([k, v]) => `${k}=${v}`)))].sort(), [store.streams])

  const selector = useMemo((): Selector | null => {
    if (kind === 'tags') {
      const tags = tagText.split('\n').map((t) => t.trim()).filter(Boolean)
      return tags.length >= 1 && tags.length <= 4 && tags.every((t) => /^[^=\s,]+=[^,]+$/.test(t)) ? { kind, tags } : null
    }
    const ids = flowIds.split(/[\s,]+/).filter(Boolean)
    return ids.length > 0 ? { kind, flowIds: ids } : null
  }, [kind, tagText, flowIds])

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
    const finalName = name.trim()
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
        </div>
        {kind === 'tags' && (
          <label className="field">
            <span>Tags, one per line</span>
            <textarea rows={3} value={tagText} placeholder={'openlive-production=<id>\nopenlive-role=iso'} onChange={(e) => setTagText(e.target.value)} />
            {tagOptions.length > 0 && (
              <span className="muted small">
                In the store:{' '}
                {tagOptions.slice(0, 12).map((t) => (
                  <button key={t} type="button" className="tag" onClick={() => setTagText((x) => (x.trim() ? `${x.trim()}\n${t}` : t))}>
                    {t}
                  </button>
                ))}
              </span>
            )}
          </label>
        )}
        {kind === 'endpoints' && (
          <label className="field">
            <span>TAMS flow ids, one per line</span>
            <textarea rows={4} value={flowIds} onChange={(e) => setFlowIds(e.target.value)} />
          </label>
        )}
        <p className="muted small">{current.hint}</p>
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
