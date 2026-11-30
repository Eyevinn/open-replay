import { useState } from 'react'
import { Empty, Page } from '../app/Page'
import { go, href } from '../app/router'
import { Icon } from '../app/icons'
import { actions, useData } from '../state/store'
import type { Selector } from '../model'

/** One line saying where a replay's cameras come from. */
export function selectorSummary(s: Selector): string {
  if (s.kind === 'production') return `Open Live production ${s.productionId}`
  if (s.kind === 'tag') return `Streams tagged ${s.tag}`
  return `${s.flowIds.length} named stream${s.flowIds.length === 1 ? '' : 's'}`
}

/** The home screen: the replays the operator can open (ADR-0006). A replay finds its cameras in the store each time it starts. */
export function Groups() {
  const { sets, setsState } = useData()
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [error, setError] = useState('')

  return (
    <Page
      title="Replays"
      subtitle="A replay finds its cameras in the store each time it starts: from an Open Live production, a tag, or streams you name."
      actions={
        <a className="btn primary" href={href('groups/new')}>
          <Icon name="plus" size={16} /> New replay
        </a>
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
      {sets.length === 0 && setsState.status === 'ok' ? (
        <Empty title="Make your first replay" action={<a className="btn primary" href={href('groups/new')}>New replay</a>}>
          Pick an Open Live production, a tag or some streams. The replay keeps working when the production is restarted.
        </Empty>
      ) : (
        <div className="cards">
          {sets.map((g) => (
            <article key={g.id} className="card">
              <div className="card-head">
                <h2>{g.name}</h2>
              </div>
              <p className="muted">{selectorSummary(g.selector)}</p>
              <div className="btn-row">
                <button className="primary" onClick={() => go(`replay/${g.id}`)}>
                  <Icon name="play" size={14} fill /> Open replay
                </button>
                <a className="btn" href={href(`groups/${g.id}`)}>
                  Edit
                </a>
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
