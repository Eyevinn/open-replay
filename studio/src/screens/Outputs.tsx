import { useEffect, useRef, useState } from 'react'
import { Page } from '../app/Page'
import { Icon } from '../app/icons'
import { ConfirmDialog } from '../components/ConfirmDialog'
import type { Output } from '../model'
import { actions, useData } from '../state/store'

const valid = (uri: string) => uri.trim() === '' || uri.trim().startsWith('srt://')

/** The places a replay's program can go. Pick one when you start a replay. */
export function Outputs() {
  const { outputs } = useData()
  const [asking, setAsking] = useState<Output | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const addresses = useRef(new Map<string, HTMLInputElement>())

  useEffect(() => {
    if (!focusId) return
    const el = addresses.current.get(focusId)
    if (el) {
      el.focus()
      setFocusId(null)
    }
  }, [focusId, outputs])

  return (
    <Page
      title="Outputs"
      actions={
        <button onClick={() => setFocusId(actions.addOutput())}>
          <Icon name="plus" size={14} /> Add output
        </button>
      }
    >
      {outputs.length === 0 && <p className="muted">No outputs yet.</p>}
      <div className="cards">
        {outputs.map((o) => (
          <article key={o.id} className="card">
            <div className="card-head">
              <h2>
                <input aria-label={`Name of ${o.name}`} className="inline-title" type="text" value={o.name} onChange={(e) => actions.updateOutput(o.id, { name: e.target.value })} />
              </h2>
              <button className="ghost" aria-label={`Delete ${o.name}`} onClick={() => setAsking(o)}>
                <Icon name="trash" size={16} />
              </button>
            </div>
            <label className="field">
              <span>SRT address</span>
              <input
                ref={(el) => {
                  if (el) addresses.current.set(o.id, el)
                  else addresses.current.delete(o.id)
                }}
                className="mono"
                type="text"
                value={o.uri}
                placeholder="srt://receiver.example.net:5031"
                onChange={(e) => actions.updateOutput(o.id, { uri: e.target.value })}
              />
            </label>
            {!valid(o.uri) && <p className="warn-line">Use an address starting with srt://</p>}
          </article>
        ))}
      </div>
      {asking && (
        <ConfirmDialog
          text={`Delete ${asking.name}? Replays that use it keep the address.`}
          confirmLabel="Delete output"
          cancelLabel="Keep"
          onConfirm={() => {
            actions.removeOutput(asking.id)
            setAsking(null)
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </Page>
  )
}
