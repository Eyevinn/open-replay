import { useEffect, useState } from 'react'
import { Icon } from '../app/icons'
import { createStorageConnection, deleteStorageConnection, fetchStorageConnections, testStorageConnection, updateStorageConnection, type StorageConnection, type StorageInput } from '../state/storage'

const EMPTY: StorageInput = { name: '', endpoint: '', useSsl: true, region: 'us-east-1', accessKey: '', secretKey: '', bucket: '', prefix: '' }
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Settings, "Storage": the S3 buckets Open Replay can write to. The secret key is typed in and sent; it is never shown, and the field is empty when a connection is edited. */
export function StoragePanel() {
  const [list, setList] = useState<StorageConnection[]>([])
  const [form, setForm] = useState<StorageInput>(EMPTY)
  /** The id being edited, or null when the form adds a new one. */
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [testing, setTesting] = useState<string | null>(null)
  const [tested, setTested] = useState<Record<string, { ok: boolean; latencyMs?: number; error?: string }>>({})
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

  const reload = () => fetchStorageConnections().then(setList).catch((e) => setError(message(e)))
  useEffect(() => { void reload() }, [])

  const set = <K extends keyof StorageInput>(k: K, v: StorageInput[K]) => setForm((f) => ({ ...f, [k]: v }))
  const edit = (c: StorageConnection) => {
    setEditing(c.id)
    setError('')
    // The secret key is not known here and is not asked from the API: the field starts empty and, left empty, keeps the stored one.
    setForm({ name: c.name, endpoint: c.endpoint, useSsl: c.useSsl, region: c.region, accessKey: c.accessKey, secretKey: '', bucket: c.bucket, prefix: c.prefix })
  }
  const cancel = () => { setEditing(null); setForm(EMPTY); setError('') }
  const save = async () => {
    setSaving(true)
    setError('')
    try {
      if (editing) await updateStorageConnection(editing, form)
      else await createStorageConnection({ ...form, secretKey: form.secretKey ?? '' })
      setEditing(null)
      setForm(EMPTY)
      await reload()
    } catch (e) {
      setError(message(e))
    } finally {
      setSaving(false)
    }
  }
  const test = async (id: string) => {
    setTesting(id)
    try {
      setTested((t) => { const { [id]: _old, ...rest } = t; return rest })
      const r = await testStorageConnection(id)
      setTested((t) => ({ ...t, [id]: r }))
    } catch (e) {
      setTested((t) => ({ ...t, [id]: { ok: false, error: message(e) } }))
    } finally {
      setTesting(null)
    }
  }
  const remove = async (id: string) => {
    setConfirmRemove(null)
    setError('')
    try {
      await deleteStorageConnection(id)
      if (editing === id) cancel()
      await reload()
    } catch (e) {
      setError(message(e))
    }
  }

  const ready = form.name.trim() && form.endpoint.trim() && form.accessKey.trim() && form.bucket.trim() && (editing || form.secretKey)
  return (
    <section className="panel">
      <h2>Storage</h2>
      <p className="muted">
        S3-compatible buckets (MinIO, AWS S3) that Open Replay can write to. The secret key is stored encrypted on the backend and is never shown again; leave it empty when you edit to keep the one that is stored.
      </p>
      <ul className="rp-list">
        {list.map((c) => (
          <li key={c.id} className="conn-row">
            <span className="strong">{c.name}</span>
            <span className="muted small conn-url">
              {c.useSsl ? 'https' : 'http'}://{c.endpoint}/{c.bucket}/{c.prefix}
            </span>
            {!c.secretKeySet && <span className="error small">No secret key</span>}
            <button className="ghost" onClick={() => void test(c.id)} disabled={testing === c.id} aria-label={`Test ${c.name}`}>
              {testing === c.id ? 'Testing…' : 'Test'}
            </button>
            {tested[c.id] && (
              <span className={tested[c.id]!.ok ? 'muted small' : 'error small'} role="status">
                {tested[c.id]!.ok ? `Works (${tested[c.id]!.latencyMs} ms)` : tested[c.id]!.error}
              </span>
            )}
            <button className="ghost" aria-label={`Edit ${c.name}`} onClick={() => edit(c)}>
              Edit
            </button>
            {confirmRemove === c.id ? (
              <span className="confirm">
                Delete this connection?
                <button className="danger" onClick={() => void remove(c.id)}>
                  Delete connection
                </button>
                <button onClick={() => setConfirmRemove(null)}>Keep</button>
              </span>
            ) : (
              <button className="ghost" aria-label={`Delete ${c.name}`} onClick={() => setConfirmRemove(c.id)}>
                <Icon name="trash" size={16} />
              </button>
            )}
          </li>
        ))}
        {list.length === 0 && <li className="muted">No storage connection yet. Add one below.</li>}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <h3>{editing ? 'Edit connection' : 'Add a connection'}</h3>
      <div className="form-row">
        <label className="field">
          <span>Storage name</span>
          <input type="text" value={form.name} placeholder="Archive MinIO" onChange={(e) => set('name', e.target.value)} />
        </label>
        <label className="field">
          <span>Endpoint</span>
          <input type="text" value={form.endpoint} placeholder="minio.example.com:9000" onChange={(e) => set('endpoint', e.target.value)} />
        </label>
        <label className="field">
          <span>Region</span>
          <input type="text" value={form.region} onChange={(e) => set('region', e.target.value)} />
        </label>
        <label className="field-inline">
          <input type="checkbox" checked={form.useSsl} onChange={(e) => set('useSsl', e.target.checked)} />
          <span>Use SSL</span>
        </label>
      </div>
      <div className="form-row">
        <label className="field">
          <span>Access key</span>
          <input type="text" autoComplete="off" value={form.accessKey} onChange={(e) => set('accessKey', e.target.value)} />
        </label>
        <label className="field">
          <span>Secret key</span>
          <input
            type="password"
            autoComplete="new-password"
            value={form.secretKey ?? ''}
            placeholder={editing ? 'Leave empty to keep the stored key' : ''}
            onChange={(e) => set('secretKey', e.target.value)}
          />
        </label>
        <label className="field">
          <span>Default bucket</span>
          <input type="text" value={form.bucket} placeholder="replays" onChange={(e) => set('bucket', e.target.value)} />
        </label>
        <label className="field">
          <span>Prefix (optional)</span>
          <input type="text" value={form.prefix} placeholder="clips/" onChange={(e) => set('prefix', e.target.value)} />
        </label>
        <button className="primary" disabled={saving || !ready} onClick={() => void save()}>
          {saving ? 'Saving…' : editing ? 'Save connection' : 'Add connection'}
        </button>
        {editing && <button onClick={cancel}>Cancel</button>}
      </div>
    </section>
  )
}
