import { useCallback, useEffect, useState } from 'react'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { graphicsApi } from '../lib/graphicsApi'
import { replaySetsApi } from '../lib/replaySetsApi'
import type { Graphic } from '../model'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const OGRAF = 'For OGraf, the address is the OGraf server’s renderer page, and the graphics are then controlled from the OGraf server.'

/** The name and address of a new graphic, or of the one being changed. A refusal of the API is shown under the address. */
function GraphicForm({ edit, onSaved, onCancel }: { edit?: Graphic; onSaved: () => void; onCancel?: () => void }) {
  const [name, setName] = useState(edit?.name ?? '')
  const [address, setAddress] = useState(edit?.address ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const id = edit?.id ?? 'new'
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      if (edit) await graphicsApi.update(edit.id, { name: name.trim(), address: address.trim() })
      else {
        await graphicsApi.create(name.trim(), address.trim())
        setName('')
        setAddress('')
      }
      onSaved()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      aria-label={edit ? `Change ${edit.name}` : 'Add a graphic'}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="form-row">
        <label className="field">
          <span>Name</span>
          <input type="text" value={name} placeholder="Score bug" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Address</span>
          <input type="text" value={address} placeholder="https://…" aria-describedby={`gfx-note-${id}`} aria-invalid={error !== ''} onChange={(e) => (setAddress(e.target.value), setError(''))} />
        </label>
        <button type="submit" className="primary" disabled={busy || !name.trim() || !address.trim()}>
          {edit ? 'Save' : 'Add graphic'}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <p className="muted small" id={`gfx-note-${id}`}>
        {OGRAF}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

/** The Graphics tab of Settings (#340): the installation's one list of graphics, kept by the API. */
export function GraphicsTab() {
  const [graphics, setGraphics] = useState<Graphic[] | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<{ graphic: Graphic; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(
    () =>
      graphicsApi.list().then(
        (list) => setGraphics(list),
        (e) => setError(`The graphics could not be read: ${message(e)}`),
      ),
    [],
  )
  useEffect(() => void load(), [load])
  const saved = () => {
    setEditing(null)
    setError('')
    void load()
  }

  /** Reads the replay sets at the moment of asking, so the question names the ones that use the graphic now. */
  const ask = async (graphic: Graphic) => {
    setError('')
    let used = ''
    try {
      const users = (await replaySetsApi.list()).filter((s) => s.dsk1 === graphic.id || s.dsk2 === graphic.id)
      if (users.length > 0) used = ` It is used by ${users.map((s) => `"${s.name}"`).join(', ')}, which will then have no graphic on that layer.`
    } catch {
      used = ' Whether a replay uses it could not be checked.'
    }
    setDeleting({ graphic, text: `Delete the graphic "${graphic.name}"?${used}` })
  }
  const cancel = useCallback(() => setDeleting(null), [])
  const remove = async () => {
    if (!deleting) return
    setBusy(true)
    try {
      await graphicsApi.remove(deleting.graphic.id)
      await load()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
      setDeleting(null)
    }
  }

  return (
    <section className="panel">
      <h2>Graphics</h2>
      <p className="muted">Web pages and images that a replay can show on its program, on DSK 1 and DSK 2. Choose them for a replay under Edit.</p>
      <ul className="rp-list">
        {graphics?.map((g) => (
          <li key={g.id} className="conn-row">
            {editing === g.id ? (
              <GraphicForm edit={g} onSaved={saved} onCancel={() => setEditing(null)} />
            ) : (
              <>
                <span className="strong">{g.name}</span>
                <span className="muted small conn-url">{g.address.startsWith('data:') ? 'Image kept in the list (data: address)' : g.address}</span>
                <button className="ghost" aria-label={`Change ${g.name}`} onClick={() => setEditing(g.id)}>
                  Change
                </button>
                <button className="ghost" aria-label={`Delete ${g.name}`} onClick={() => void ask(g)}>
                  Delete
                </button>
              </>
            )}
          </li>
        ))}
        {graphics?.length === 0 && <li className="muted">No graphics yet.</li>}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <GraphicForm onSaved={saved} />
      {deleting && <ConfirmDialog text={deleting.text} confirmLabel="Delete graphic" busy={busy} onConfirm={() => void remove()} onCancel={cancel} />}
    </section>
  )
}
