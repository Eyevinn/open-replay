import { useEffect, useState } from 'react'
import { API_URL } from '../api'
import { parseMeterFrame, silentFrame, type MeterFrame } from './levels'

const RETRY_MS = 5000
/** A feed that goes quiet this long reads as silence, not as the last level held for ever. */
const STALE_MS = 3000

/**
 * The level meters of a replay's PGM and PRV programs, from the API's server-sent events (`/groups/:id/meters`). The API holds
 * the Strom key; this only opens the feed. It reconnects after 5 s, and a replay started again (new flows) opens a new one:
 * `flowKey` is the flows' ids. Without EventSource (or while `enabled` is false) the frame stays empty.
 */
export function useProgramMeters(groupId: string, flowKey: string, enabled = true): MeterFrame {
  const [frame, setFrame] = useState<MeterFrame>({})
  useEffect(() => {
    setFrame({})
    if (!enabled || typeof EventSource === 'undefined') return
    let source: EventSource | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let stale: ReturnType<typeof setTimeout> | null = null
    let closed = false
    const arm = () => {
      if (stale) clearTimeout(stale)
      stale = setTimeout(() => setFrame(silentFrame), STALE_MS)
    }
    const open = () => {
      const es = new EventSource(new URL(`${API_URL}/api/v1/groups/${encodeURIComponent(groupId)}/meters`, window.location.href).href)
      source = es
      es.onmessage = (e: MessageEvent<string>) => {
        setFrame(parseMeterFrame(e.data))
        arm()
      }
      es.onerror = () => {
        es.close()
        if (stale) clearTimeout(stale)
        setFrame(silentFrame)
        if (!closed) retry = setTimeout(open, RETRY_MS)
      }
    }
    open()
    return () => {
      closed = true
      source?.close()
      if (retry) clearTimeout(retry)
      if (stale) clearTimeout(stale)
    }
  }, [groupId, flowKey, enabled])
  return frame
}
