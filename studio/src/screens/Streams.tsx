import { useMemo, useState } from 'react'
import { go, href } from '../app/router'
import { Icon } from '../app/icons'
import { RecordedState, TagList } from '../components/Bits'
import { ReplayPanel } from '../components/ReplayPanel'
import { useNow } from '../lib/useNow'
import { productionOptions } from '../lib/productionTags'
import { actions, isLive, useData } from '../state/store'

/** Browse what the store holds: every recorded stream with its tags, format and extent. Replays are made under Replays. */
export function Streams() {
  const now = useNow()
  const { store, connections, connectionId } = useData()
  const all = store.streams
  const [query, setQuery] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [production, setProduction] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [liveOnly, setLiveOnly] = useState(false)

  const tagOptions = useMemo(() => [...new Set(all.flatMap((s) => Object.entries(s.tags).map(([k, v]) => `${k}=${v}`)))].sort(), [all])
  const productions = useMemo(() => productionOptions(all), [all])
  const hasTag = (s: (typeof all)[number], tag: string) => Object.entries(s.tags).some(([k, v]) => `${k}=${v}` === tag)
  const shown = all.filter(
    (s) =>
      s.label.toLowerCase().includes(query.trim().toLowerCase()) &&
      (!tagFilter || Object.entries(s.tags).some(([k, v]) => `${k}=${v}` === tagFilter)) &&
      (!production || hasTag(s, production)) &&
      (!liveOnly || isLive(s)),
  )

  const pickedStreams = all.filter((s) => picked.has(s.id))
  // The time axis the bars share: from the earliest start to the latest end (a live stream counts up to now).
  const axisStart = Math.min(...shown.map((x) => x.startedAt), now)
  const axisEnd = Math.max(...shown.map((x) => x.endedAt ?? now), axisStart + 1)
  const bar = (x: (typeof all)[number]) => ({
    left: `${((x.startedAt - axisStart) / (axisEnd - axisStart)) * 100}%`,
    width: `${Math.max(1, (((x.endedAt ?? now) - x.startedAt) / (axisEnd - axisStart)) * 100)}%`,
  })
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p)
      if (!next.delete(id)) next.add(id)
      return next
    })

  return (
    <section className="page wide">
      <div className="streams-layout">
        <div className="streams-main">
          <div className="page-head">
            <div>
              <h1>Streams</h1>
              <p className="page-sub">Recorded streams in the store. Tick the ones to replay and start the replay from the panel.</p>
            </div>
          </div>
          <div className="page-body">
      {store.status === 'error' && (
        <p className="notice" role="alert">
          The store could not be read: {store.error}
        </p>
      )}
      {store.status === 'ok' && all.length === 0 && <p className="muted">The store holds no recordings yet. Streams appear here once something is written to it.</p>}
      <div className="filters">
        {connections.length > 1 && (
          <label className="field-inline">
            <span className="sr-only">Store</span>
            <select
              value={connectionId}
              onChange={(e) => {
                actions.selectConnection(e.target.value)
                setPicked(new Set())
                setProduction('')
                setTagFilter('')
              }}
            >
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field-inline">
          <span className="sr-only">Search label</span>
          <Icon name="search" size={16} />
          <input type="search" placeholder="Search label" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label className="field-inline">
          <span className="sr-only">Filter by production</span>
          <select value={production} onChange={(e) => setProduction(e.target.value)}>
            <option value="">Any production</option>
            {productions.map((p) => (
              <option key={p.tag} value={p.tag}>
                {p.name ? `${p.name} · ${p.tag.slice(p.tag.indexOf('=') + 1)}` : p.tag.slice(p.tag.indexOf('=') + 1)} ({p.cameras})
              </option>
            ))}
          </select>
        </label>
        <label className="field-inline">
          <span className="sr-only">Filter by tag</span>
          <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
            <option value="">Any tag</option>
            {tagOptions.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={liveOnly} onChange={(e) => setLiveOnly(e.target.checked)} /> Live only
        </label>
      </div>
      <p className="muted" aria-label="Streams shown">
        {store.status === 'ok' ? `${shown.length} stream${shown.length === 1 ? '' : 's'} shown` : store.status === 'loading' ? 'Reading the store' : 'Store not reachable'}
        {shown.length > 0 && !shown.every((x) => picked.has(x.id)) && (
          <>
            {' · '}
            <button className="link" onClick={() => setPicked((p) => new Set([...p, ...shown.map((x) => x.id)]))}>
              Select all
            </button>
          </>
        )}
        {shown.some((x) => picked.has(x.id)) && (
          <>
            {' · '}
            <button className="link" onClick={() => setPicked((p) => new Set([...p].filter((id) => !shown.some((x) => x.id === id))))}>
              Unselect all
            </button>
          </>
        )}
      </p>
      <table className="table">
        <thead>
          <tr>
            <th>
              <span className="sr-only">Select</span>
            </th>
            <th>Label</th>
            <th>Tags</th>
            <th>Format</th>
            <th>Recorded</th>
            <th>Timeline</th>
            <th>Id</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => (
            <tr key={s.id}>
              <td>
                <input type="checkbox" aria-label={`Select ${s.label}`} checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
              </td>
              <td className="strong">{s.label}</td>
              <td>
                <TagList tags={s.tags} />
              </td>
              <td className="muted">{s.format}</td>
              <td>
                <RecordedState stream={s} now={now} />
              </td>
              <td>
                <span className="rbar" aria-hidden="true">
                  <span style={bar(s)} />
                </span>
              </td>
              <td className="muted small">{s.id}</td>
            </tr>
          ))}
          {shown.length === 0 && (
            <tr>
              <td colSpan={7} className="muted center">
                No stream matches. Clear a filter to see more.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="hint">Everything here comes from the store: labels, tags, format and the first and last segment.</p>
          </div>
        </div>
        <ReplayPanel streams={pickedStreams} onRemove={toggle} onClear={() => setPicked(new Set())} />
      </div>
    </section>
  )
}
