import { useRef, useState } from 'react'
import { libraryApi, type StorageObject } from '../lib/libraryApi'
import { useDestinations } from './exportDestination'
import { startImport, startLocalImport } from './mediaImport'

const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`)
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * The Import action of the Clips tab (#239): pick a storage connection, then an object of its list or type an object key, and the file is
 * imported as a clip of this group. The button is hidden while there is no storage connection (the same rule as the export destination pick).
 * "This computer" (#240) uploads a file from the operator's disk to Open Replay in parts and imports it; the API refuses a file above Strom's
 * limit or one that does not fit on its disk before the first part, and the reason is shown here.
 */
export function ImportButton({ groupId }: { groupId: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" id="importClip" className={open ? 'on' : ''} aria-expanded={open} title="Import a file from a storage connection or from this computer as a clip" onClick={() => setOpen(!open)}>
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
  // Without a storage connection only this computer is left.
  const [source, setSource] = useState<'storage' | 'local'>(connections.length === 0 ? 'local' : 'storage')
  const [file, setFile] = useState<File | null>(null)
  const [share, setShare] = useState<number | null>(null)
  const stop = useRef<AbortController | null>(null)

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
  const goLocal = async () => {
    if (!file) return
    setBusy(true)
    setErr(null)
    setShare(0)
    stop.current = new AbortController()
    const problem = await startLocalImport(groupId, file, setShare, stop.current.signal)
    stop.current = null
    setBusy(false)
    setShare(null)
    if (problem) setErr(`Could not import the file: ${problem}`)
    else onClose()
  }
  const cancel = () => {
    stop.current?.abort()
    onClose()
  }
  const pickSource = (
    <span role="radiogroup" aria-label="Import from">
      <label>
        <input type="radio" name="impsrc" checked={source === 'storage'} disabled={busy || connections.length === 0} onChange={() => { setSource('storage'); setErr(null) }} />
        <span>Storage connection</span>
      </label>
      <label>
        <input type="radio" name="impsrc" checked={source === 'local'} disabled={busy} onChange={() => { setSource('local'); setErr(null) }} />
        <span>This computer</span>
      </label>
    </span>
  )
  if (source === 'local') {
    return (
      <div className="impanel" role="dialog" aria-label="Import a file">
        {pickSource}
        <label>
          <span>File</span>
          <input type="file" aria-label="Local file" disabled={busy} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(null) }} />
        </label>
        {file && <span className="mono">{file.name} {size(file.size)}</span>}
        {share !== null && (
          <span role="progressbar" aria-label="Upload" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
            Uploading {Math.round(share * 100)}%
          </span>
        )}
        {err && (
          <span className="exerr" role="alert">
            {err}
          </span>
        )}
        <button type="button" className="go" disabled={busy || !file} onClick={() => void goLocal()}>
          Import file
        </button>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    )
  }
  return (
    <div className="impanel" role="dialog" aria-label="Import a file">
      {pickSource}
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
