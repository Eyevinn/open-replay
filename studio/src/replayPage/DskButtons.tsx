import { useEffect, useRef, useState } from 'react'
import { graphicsApi, setDsk } from '../lib/graphicsApi'
import { replaySetsApi } from '../lib/replaySetsApi'
import type { SharedState } from '../lib/replayShared/state'
import type { DskLayer } from '../model'
import { toast } from './overlays'
import { useKeyHint, useShortcuts } from './useShortcuts'
import './dsk.css'

/** How long an answered click is shown while the shared state has not said it yet. */
const SETTLE_MS = 3000

export interface DskProps {
  replayId: string
  flowId: string | null
  /** The layers as the shared replay state says (ADR-0025); the last known while the socket is down. */
  layers: SharedState['graphics']
  /** False while the socket is down: the state shown may be old, so the buttons are off. */
  connected: boolean
}

/** The names of the graphics on the replay's layers, read again for each new flow. */
function useLayerNames(replayId: string, flowId: string | null, wanted: boolean): Partial<Record<DskLayer, string>> {
  const [names, setNames] = useState<Partial<Record<DskLayer, string>>>({})
  useEffect(() => {
    if (!wanted) return
    let cancelled = false
    Promise.all([replaySetsApi.list(), graphicsApi.list()]).then(
      ([sets, graphics]) => {
        const set = sets.find((s) => s.id === replayId)
        const nameOf = (id?: string) => graphics.find((g) => g.id === id)?.name
        if (!cancelled) setNames({ 1: nameOf(set?.dsk1), 2: nameOf(set?.dsk2) })
      },
      (e) => console.warn('could not read the graphics names', e),
    )
    return () => {
      cancelled = true
    }
  }, [replayId, flowId, wanted])
  return names
}

/** One layer: what the button shows, and the click. A click shows at once and is put back, with the reason, when it fails. */
function useLayer(replayId: string, layer: DskLayer, real: boolean) {
  const [asked, setAsked] = useState<boolean | null>(null)
  const busy = useRef(false)
  // The state has caught up (or moved): it is what is shown again.
  useEffect(() => setAsked(null), [real])
  useEffect(() => {
    if (asked === null) return
    const t = setTimeout(() => !busy.current && setAsked(null), SETTLE_MS)
    return () => clearTimeout(t)
  }, [asked])
  const on = asked ?? real
  const flip = async () => {
    if (busy.current) return
    busy.current = true
    const next = !on
    setAsked(next)
    try {
      await setDsk(replayId, layer, next)
    } catch (e) {
      setAsked(null)
      toast(`Could not turn DSK ${layer} ${next ? 'on' : 'off'}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      busy.current = false
    }
  }
  return { on, flip }
}

/** The DSK 1 and DSK 2 buttons of the replay page (#340), and their shortcuts. A layer with no graphic has neither; with none, nothing is drawn. */
export function DskButtons({ replayId, flowId, layers, connected }: DskProps) {
  const loaded = { 1: layers?.dsk1.loaded === true, 2: layers?.dsk2.loaded === true }
  const names = useLayerNames(replayId, flowId, loaded[1] || loaded[2])
  const one = useLayer(replayId, 1, layers?.dsk1.on === true)
  const two = useLayer(replayId, 2, layers?.dsk2.on === true)
  const hint = useKeyHint()
  const all = [
    { layer: 1 as const, id: 'dsk1', ...one },
    { layer: 2 as const, id: 'dsk2', ...two },
  ].filter((b) => loaded[b.layer])
  useShortcuts(Object.fromEntries(all.map((b) => [b.id, (e: KeyboardEvent) => void (connected && !e.repeat && b.flip())])))
  if (all.length === 0) return null
  return (
    <div className="rp-dsk" role="group" aria-label="Graphics">
      {all.map((b) => (
        <button
          key={b.layer}
          type="button"
          className={`rp-hbtn${b.on ? ' on' : ''}`}
          aria-pressed={b.on}
          disabled={!connected}
          title={connected ? hint(`DSK ${b.layer}`, b.id) : 'Reconnecting to the replay'}
          onClick={() => void b.flip()}
        >
          DSK {b.layer}
          {names[b.layer] && <span className="rp-dsk-name">{names[b.layer]}</span>}
        </button>
      ))}
    </div>
  )
}
