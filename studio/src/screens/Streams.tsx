import { Fragment, useMemo, useState } from 'react'
import { Icon } from '../app/icons'
import { displayName, groupStreams, frameRate } from '../lib/sourceGroups'
import { sourcesOf } from '../lib/sources'
import { useNow } from '../lib/useNow'
import { actions, useData } from '../state/store'
import type { Stream } from '../model'

const pad = (n: number) => String(n).padStart(2, '0')

/** `HH:MM` for today, `D Mon HH:MM` for an earlier day. */
function since(epochMs: number, now: number): string {
  const d = new Date(epochMs)
  const t = new Date(now)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const sameDay = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate()
  return sameDay ? time : `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })} ${time}`
}

const format = (s: Stream) => [s.format, frameRate(s)].filter(Boolean).join(' · ')

/** What the store holds, information only: every recorded stream with its lamp, production, format and lag. A row opens to the technical detail. */
export function Streams() {
  const now = useNow()
  const { store, connections, connectionId, sets } = useData()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const all = store.streams

  const rows = useMemo(() => groupStreams(all).flatMap((g) => g.streams.map((s) => ({ s, group: g, name: displayName(s, g) }))), [all])
  const q = query.trim().toLowerCase()
  const shown = rows.filter((r) => !q || r.name.toLowerCase().includes(q) || r.group.name.toLowerCase().includes(q) || r.s.id.toLowerCase().includes(q))
  const recording = all.filter((s) => s.endedAt === null).length
  const storeName = connections.find((c) => c.id === connectionId)?.name ?? ''
  const usedBy = (s: Stream) => (sets ?? []).filter((r) => sourcesOf(r, all).some((x) => x.flowId === s.id)).map((r) => r.name)

  return (
    <section className="page wide">
      <div className="page-head">
        <h1>Streams</h1>
        <span className="muted small">
          {recording} recording{storeName ? ` · ${storeName}` : ''}
        </span>
      </div>
      <div className="page-body">
        {store.status === 'error' && (
          <p className="notice" role="alert">
            The store could not be read: {store.error}
          </p>
        )}
        {store.status === 'ok' && all.length === 0 && <p className="muted">The store holds no recordings yet. Streams appear here once something is written to it.</p>}
        {store.status === 'loading' && <p className="muted">Reading the store</p>}
        <div className="filters">
          {connections.length > 1 && (
            <label className="field-inline">
              <span className="sr-only">Store</span>
              <select
                value={connectionId}
                onChange={(e) => {
                  actions.selectConnection(e.target.value)
                  setOpen(null)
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
            <span className="sr-only">Find a stream</span>
            <Icon name="search" size={16} />
            <input type="search" placeholder="Find a stream, production or flow id" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
        {store.status === 'ok' && all.length > 0 && (
          <table className="table streams-table">
            <thead>
              <tr>
                <th className="c-lamp">
                  <span className="sr-only">Status</span>
                </th>
                <th>Name</th>
                <th className="c-prod">Production</th>
                <th>Format</th>
                <th className="c-lag">Behind live</th>
                <th className="c-since">Recording since</th>
                <th className="c-chev">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ s, group, name }) => {
                const stopped = s.endedAt !== null
                const behind = !stopped && s.lagMs >= 1000
                const lamp = stopped ? { cls: '', tip: 'Stopped' } : behind ? { cls: 'warn', tip: 'Falling behind' } : { cls: 'on', tip: 'Recording' }
                const isOpen = open === s.id
                const used = isOpen ? usedBy(s) : []
                return (
                  <Fragment key={s.id}>
                    <tr className="row-click" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.id)}>
                      <td className="c-lamp">
                        <span className={`lamp ${lamp.cls}`.trim()} title={lamp.tip} role="img" aria-label={lamp.tip} />
                      </td>
                      <td style={{ fontWeight: 500 }}>{name}</td>
                      <td className="muted c-prod">{group.name}</td>
                      <td className="muted">{s.format}</td>
                      <td className={`c-lag ${behind ? 'amber' : 'muted'}`}>{stopped ? '' : `${(s.lagMs / 1000).toFixed(1)} s`}</td>
                      <td className="muted c-since">{stopped ? 'Stopped' : since(s.startedAt, now)}</td>
                      <td className="muted c-chev">{isOpen ? '▾' : '▸'}</td>
                    </tr>
                    {isOpen && (
                      <tr className="stream-more">
                        <td colSpan={7}>
                          <dl>
                            <dt>Flow id</dt>
                            <dd className="mono">{s.id}</dd>
                            <dt>Format</dt>
                            <dd>{format(s)}</dd>
                            <dt>Tags</dt>
                            <dd>
                              {Object.entries(s.tags).length === 0 ? (
                                <span className="muted">No tags</span>
                              ) : (
                                Object.entries(s.tags).map(([k, v]) => (
                                  <span key={k} className="tag mono">
                                    {k}={v}
                                  </span>
                                ))
                              )}
                            </dd>
                            <dt>Recorded</dt>
                            <dd>{stopped ? `${since(s.startedAt, now)} to ${since(s.endedAt as number, now)}` : `${since(s.startedAt, now)} until now`}</dd>
                            <dt>Used by</dt>
                            <dd>{used.length > 0 ? used.join(', ') : <span className="muted">No replay</span>}</dd>
                          </dl>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted center">
                    No stream matches.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}
