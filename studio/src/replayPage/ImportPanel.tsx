import { useState } from 'react'
import { libraryApi, type StorageObject } from '../lib/libraryApi'
import { useDestinations } from './exportDestination'
import { startImport } from './mediaImport'

const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`)
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * The Import action of the Clips tab (#239): pick a storage connection, then an object of its list or type an object key, and the file is
 * imported as a clip of this group. The button is hidden while there is no storage connection (the same rule as the export destination pick).
 * Local disk is not offered here.
 */
export function ImportButton({ groupId }: { groupId: string }) {
  const { connections } = useDestinations()
  const [open, setOpen] = useState(false)
  if (connections.length === 0) return null
  return (
    <>
      <button type="button" id="importClip" className={open ? 'on' : ''} aria-expanded={open} title="Import a file from a storage connection as a clip" onClick={() => setOpen(!open)}>
        Import
      </button>
      {open && <ImportPanel groupId={groupId} onClose={() => setOpen(false)} />}
    </>
  )
}

function ImportPanel({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const { connections } = useDestinations()
  const [conn, setConn] = useState(connections[0]?.id ?? '')
  const [objects, setObjects] = useState<StorageObject[]>([])
  const [next, setNext] = useState<string | undefined>()
  const [listed, setListed] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)

  const list = async (token?: string) => {
    setErr(null)
    try {
      const page = await libraryApi.storageObjects(conn, token ? { token } : {})
      setObjects((o) => (token ? [...o, ...page.objects] : page.objects))
      setNext(page.nextToken)
      setListed(true)
    } catch (e) {
      setErr(`Could not list the files: ${why(e)}`)
    }
  }
  const go = async () => {
    setBusy(true)
    const ok = await startImport(groupId, conn, key.trim())
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <div className="impanel" role="dialog" aria-label="Import a file">
      <label>
        <span>Connection</span>
        <select
          aria-label="Import connection"
          value={conn}
          onChange={(e) => {
            setConn(e.target.value)
            setObjects([])
            setNext(undefined)
            setListed(false)
            setKey('')
          }}
        >
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.bucket})
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={() => void list()}>
        List files
      </button>
      {err && (
        <span className="exerr" role="alert">
          {err}
        </span>
      )}
      {listed && objects.length === 0 && <span className="exempty">No files under this connection.</span>}
      {objects.length > 0 && (
        <ul className="implist" aria-label="Files">
          {objects.map((o) => (
            <li key={o.key}>
              <button type="button" className={o.key === key ? 'on' : ''} title={o.key} onClick={() => setKey(o.key)}>
                {o.key} <span className="mono">{size(o.size)}</span>
              </button>
            </li>
          ))}
          {next && (
            <li>
              <button type="button" onClick={() => void list(next)}>
                More files
              </button>
            </li>
          )}
        </ul>
      )}
      <label>
        <span>Object key</span>
        <input aria-label="Object key" value={key} placeholder="folder/match.mp4" onChange={(e) => setKey(e.target.value)} />
      </label>
      <button type="button" className="go" disabled={busy || key.trim() === '' || key.trim().endsWith('/')} onClick={() => void go()}>
        Import file
      </button>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </div>
  )
}
