import { useEffect, useState } from 'react'
import { Page } from '../app/Page'
import { Icon } from '../app/icons'
import { Pill } from '../components/Bits'
import { api } from '../lib/api'
import { LIVE_MARGIN_MAX_MS, LIVE_MARGIN_MIN_MS, parseLiveMargin } from '../lib/liveMargin'
import { LENGTHS, checkLengths } from '../replayPage/quickLogic'
import { RpIcon } from '../replayPage/overlays'
import { actions, useData } from '../state/store'
import { AudioTransitionSettings } from './AudioTransitionSettings'
import { GraphicsTab } from './GraphicsTab'
import { ShortcutsTab } from './ShortcutsTab'
import { VideoTransitionSettings } from './VideoTransitionSettings'
import { StoragePanel } from './StoragePanel'

export function SettingsScreen() {
  const { settings, store, connections, connectionId } = useData()
  const [newName, setNewName] = useState('')
  const [newUrl, setNewUrl] = useState('')
  const [adding, setAdding] = useState(false)
  const [connError, setConnError] = useState('')
  const [testing, setTesting] = useState<string | null>(null)
  const [tested, setTested] = useState<Record<string, { ok: boolean; latencyMs?: number; error?: string }>>({})
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
  const add = async () => {
    setAdding(true)
    setConnError('')
    try {
      await actions.addConnection(newName.trim(), newUrl.trim())
      setNewName('')
      setNewUrl('')
    } catch (e) {
      setConnError(message(e))
    } finally {
      setAdding(false)
    }
  }
  const test = async (id: string) => {
    setTesting(id)
    try {
      const result = await actions.testConnection(id)
      setTested((t) => ({ ...t, [id]: result }))
    } catch (e) {
      setTested((t) => ({ ...t, [id]: { ok: false, error: message(e) } }))
    } finally {
      setTesting(null)
    }
  }
  const remove = async (id: string) => {
    setConfirmRemove(null)
    setConnError('')
    try {
      await actions.removeConnection(id)
    } catch (e) {
      setConnError(message(e))
    }
  }
  const [tag, setTag] = useState('')
  const [tagError, setTagError] = useState('')
  // The Replay and Clip lengths: a draft of input texts, applied by Save when it passes the rules.
  const savedLengths = (settings.replayLengths ?? LENGTHS).map(String)
  const [draftLengths, setDraftLengths] = useState<string[] | null>(null)
  const [lengthsError, setLengthsError] = useState('')
  const shownLengths = draftLengths ?? savedLengths
  const lengthsChanged = shownLengths.join(',') !== savedLengths.join(',')
  const editLengths = (next: string[]) => { setDraftLengths(next); setLengthsError('') }
  const saveLengths = () => {
    const r = checkLengths(shownLengths)
    if (!r.ok) return setLengthsError(r.error)
    actions.updateSettings({ replayLengths: r.lengths })
    setDraftLengths(null)
    setLengthsError('')
  }
  const [confirmReset, setConfirmReset] = useState(false)
  const [tab, setTab] = useState<'general' | 'graphics' | 'shortcuts'>('general')

  // The live margin: what this browser chose, else what the backend runs with (REPLAY_LIVE_MARGIN_MS, 2000 ms when not set).
  const [backendMargin, setBackendMargin] = useState<number | null | undefined>(undefined)
  const [marginText, setMarginText] = useState(settings.liveMarginMs === undefined ? '' : String(settings.liveMarginMs))
  const [marginError, setMarginError] = useState('')
  useEffect(() => {
    api<{ liveMarginMs: number | null }>('/config')
      .then((c) => setBackendMargin(c.liveMarginMs))
      .catch(() => setBackendMargin(undefined))
  }, [])
  const saveMargin = () => {
    const text = marginText.trim()
    if (text === '') {
      actions.updateSettings({ liveMarginMs: undefined })
      return setMarginError('')
    }
    const ms = parseLiveMargin(text)
    if (ms === null) return setMarginError(`Type whole milliseconds, ${LIVE_MARGIN_MIN_MS} to ${LIVE_MARGIN_MAX_MS}.`)
    actions.updateSettings({ liveMarginMs: ms })
    setMarginError('')
  }
  const defaultMargin = backendMargin === undefined ? 2000 : backendMargin

  const addTag = () => {
    const t = tag.trim()
    if (!t) return setTagError('Type a tag name.')
    if (settings.markTags.some((x) => x.toLowerCase() === t.toLowerCase())) return setTagError('That tag is already there.')
    actions.updateSettings({ markTags: [...settings.markTags, t] })
    setTag('')
    setTagError('')
  }

  return (
    <Page title="Settings">
      <img className="settings-logo" src="/wordmark-light.svg" alt="Open Replay" />
      <div className="stabs" role="tablist" aria-label="Settings">
        {(['general', 'graphics', 'shortcuts'] as const).map((t) => (
          <button key={t} type="button" role="tab" id={`stab-${t}`} aria-selected={tab === t} aria-controls="stab-panel" className={tab === t ? 'on' : undefined} onClick={() => setTab(t)}>
            {t === 'general' ? 'General' : t === 'graphics' ? 'Graphics' : 'Shortcuts'}
          </button>
        ))}
      </div>
      {tab === 'shortcuts' && (
        <div id="stab-panel" role="tabpanel" aria-labelledby="stab-shortcuts">
          <ShortcutsTab />
        </div>
      )}
      {tab === 'graphics' && (
        <div id="stab-panel" role="tabpanel" aria-labelledby="stab-graphics">
          <GraphicsTab />
        </div>
      )}
      {tab === 'general' && (
      <div id="stab-panel" role="tabpanel" aria-labelledby="stab-general">
      <section className="panel">
        <h2>TAMS stores</h2>
        <p className="muted">
          The stores that hold the recordings. The Default one is set where the backend runs. A store you add is read with the backend's own OSC access token, so only OSC TAMS gateways are accepted, and nothing secret is kept here.
        </p>
        <ul className="rp-list">
          {connections.map((c) => (
            <li key={c.id} className="conn-row">
              <span className="strong">{c.name}</span>
              {c.readOnly && <Pill>Default</Pill>}
              {c.id === connectionId && store.status === 'ok' && <Pill tone="ok">Showing · {store.streams.length} source{store.streams.length === 1 ? '' : 's'}</Pill>}
              {c.id === connectionId && store.status === 'error' && <Pill tone="bad">Not reachable</Pill>}
              <span className="muted small conn-url">{c.gatewayUrl}</span>
              <button className="ghost" onClick={() => void test(c.id)} disabled={testing === c.id}>
                {testing === c.id ? 'Testing…' : 'Test'}
              </button>
              {tested[c.id] && (
                <span className={tested[c.id]!.ok ? 'muted small' : 'error small'} role="status">
                  {tested[c.id]!.ok ? `Works (${tested[c.id]!.latencyMs} ms)` : tested[c.id]!.error}
                </span>
              )}
              {!c.readOnly &&
                (confirmRemove === c.id ? (
                  <span className="confirm">
                    Delete this store?
                    <button className="danger" onClick={() => void remove(c.id)}>
                      Delete store
                    </button>
                    <button onClick={() => setConfirmRemove(null)}>Keep</button>
                  </span>
                ) : (
                  <button className="ghost" aria-label={`Delete ${c.name}`} onClick={() => setConfirmRemove(c.id)}>
                    <Icon name="trash" size={16} />
                  </button>
                ))}
            </li>
          ))}
          {connections.length === 0 && <li className="muted">No store is set. Set TAMS_GATEWAY_URL where the backend runs, or add one below.</li>}
        </ul>
        {connError && (
          <p className="error" role="alert">
            {connError}
          </p>
        )}
        <div className="form-row">
          <label className="field">
            <span>Name</span>
            <input type="text" value={newName} placeholder="Dev store" onChange={(e) => setNewName(e.target.value)} />
          </label>
          <label className="field">
            <span>Gateway address</span>
            <input type="text" value={newUrl} placeholder="https://tenant-name.eyevinn-tams-gateway.auto.prod.osaas.io" onChange={(e) => setNewUrl(e.target.value)} />
          </label>
          <button className="primary" disabled={adding || !newName.trim() || !newUrl.trim()} onClick={() => void add()}>
            {adding ? 'Adding…' : 'Add store'}
          </button>
        </div>
      </section>

      <StoragePanel />

      <VideoTransitionSettings />

      <AudioTransitionSettings />

      <section className="panel">
        <h2>Tags for marks and clips</h2>
        <p className="muted">The buttons offered when marking a moment.</p>
        <div className="chips">
          {settings.markTags.map((t) => (
            <span key={t} className="chip-key">
              {t}
              <button className="icon-btn" aria-label={`Remove tag ${t}`} onClick={() => actions.updateSettings({ markTags: settings.markTags.filter((x) => x !== t) })}>
                <Icon name="x" size={12} />
              </button>
            </span>
          ))}
        </div>
        <div className="add-row">
          <label className="field-inline">
            <span className="sr-only">New tag</span>
            <input type="text" value={tag} placeholder="Highlight" onChange={(e) => { setTag(e.target.value); setTagError('') }} onKeyDown={(e) => e.key === 'Enter' && addTag()} />
          </label>
          <button onClick={addTag}>Add tag</button>
        </div>
        {tagError && (
          <p className="error" role="alert">
            {tagError}
          </p>
        )}
      </section>

      <section className="panel">
        <h2>Replay and clip lengths</h2>
        <div className="len-row">
          <span className="len-btn" aria-hidden="true">
            <RpIcon name="replay" /> Replay
          </span>
          <span className="len-btn teal" aria-hidden="true">
            <RpIcon name="cut" /> Clip
          </span>
          <div className="len-boxes">
            {shownLengths.map((t, i) => (
              <span key={i} className="len-box">
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={`Length ${i + 1}`}
                  value={t}
                  size={Math.max(2, t.length)}
                  onChange={(e) => editLengths(shownLengths.map((x, j) => (j === i ? e.target.value : x)))}
                  onKeyDown={(e) => e.key === 'Enter' && saveLengths()}
                />
                <span className="len-s" aria-hidden="true">s</span>
                <button type="button" className="len-x" aria-label={`Remove length ${i + 1}`} onClick={() => editLengths(shownLengths.filter((_, j) => j !== i))}>
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
            <button type="button" className="len-add" aria-label="Add a length" onClick={() => editLengths([...shownLengths, ''])}>
              +
            </button>
          </div>
          <button className="primary" aria-label="Save lengths" disabled={!lengthsChanged} onClick={saveLengths}>
            Save
          </button>
        </div>
        {lengthsError && (
          <p className="error" role="alert">
            {lengthsError}
          </p>
        )}
      </section>

      <section className="panel">
        <h2>Live margin</h2>
        <p className="muted">
          How far behind the live edge a replay plays, so that the footage is there when it is shown. It is read when a replay starts: one that is already running keeps its margin until you start it again.
        </p>
        <div className="form-row">
          <label className="field">
            <span>Live margin (ms)</span>
            <input
              type="text"
              inputMode="numeric"
              value={marginText}
              placeholder={defaultMargin === null ? 'Chosen by Strom' : String(defaultMargin)}
              aria-describedby="live-margin-note"
              onChange={(e) => { setMarginText(e.target.value); setMarginError('') }}
              onKeyDown={(e) => e.key === 'Enter' && saveMargin()}
            />
          </label>
          <button className="primary" onClick={saveMargin}>
            Save
          </button>
          <button
            className="ghost"
            disabled={settings.liveMarginMs === undefined && marginText === ''}
            onClick={() => { setMarginText(''); setMarginError(''); actions.updateSettings({ liveMarginMs: undefined }) }}
          >
            Use the default
          </button>
        </div>
        <p className="muted small">
          {settings.liveMarginMs === undefined ? 'Using the default' : `Set to ${settings.liveMarginMs} ms`}
          {defaultMargin === null ? ': Strom chooses the margin from the segment length.' : `: ${defaultMargin} ms, as set where the backend runs.`}
        </p>
        {marginError && (
          <p className="error" role="alert">
            {marginError}
          </p>
        )}
        <p className="muted small" id="live-margin-note">
          Note: with 0.5 s segments we do not recommend a margin under 800 ms, and with 1 s segments not under 1500 ms.
        </p>
      </section>

      <section className="panel">
        <h2>Studio data</h2>
        <p className="muted">Groups and outputs are kept in this browser. Marks, clips and playlists are kept by the Open Replay API. The recordings are not touched.</p>
        {confirmReset ? (
          <span className="confirm">
            Forget all outputs?
            <button className="danger" onClick={() => { actions.clearStudioData(); setConfirmReset(false) }}>
              Forget them
            </button>
            <button onClick={() => setConfirmReset(false)}>Keep my data</button>
          </span>
        ) : (
          <button onClick={() => setConfirmReset(true)}>Clear studio data</button>
        )}
      </section>
      </div>
      )}
    </Page>
  )
}
