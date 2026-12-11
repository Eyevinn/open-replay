import type { ReplayStatus } from '../lib/replayApi'

/** How often the replay route asks the backend whether its replay is still the one it shows, in ms. */
export const WATCH_MS = 3000

/**
 * What a new status means for the replay the page shows. `stopped`: it was running and is not now (someone stopped it, or its
 * flow is gone). `restarted`: it runs on another flow (a restart builds a new one). `started`: it was stopped and runs now (started elsewhere). `taken`: the same flow, but the other group is on air now. Otherwise null: nothing to tell.
 */
export function change(prev: ReplayStatus | null, next: ReplayStatus): 'stopped' | 'restarted' | 'started' | 'taken' | null {
  if (!prev) return null
  if (!prev.running) return next.running ? 'started' : null
  if (!next.running) return 'stopped'
  if (next.flowId !== prev.flowId) return 'restarted'
  // Someone else took (ADR-0019): the roles of the two groups changed under this page.
  return next.onAir !== prev.onAir ? 'taken' : null
}
