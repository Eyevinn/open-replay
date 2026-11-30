import type { ReplayStatus } from '../lib/replayApi'

/** How often the replay route asks the backend whether its replay is still the one it shows, in ms. */
export const WATCH_MS = 3000

/**
 * What a new status means for the replay the page shows. `stopped`: it was running and is not now (someone stopped it, or its
 * flow is gone). `restarted`: it runs on another flow (a restart builds a new one). `started`: it was stopped and runs now (started elsewhere). Otherwise null: nothing to tell.
 */
export function change(prev: ReplayStatus | null, next: ReplayStatus): 'stopped' | 'restarted' | 'started' | null {
  if (!prev) return null
  if (!prev.running) return next.running ? 'started' : null
  if (!next.running) return 'stopped'
  return next.flowId !== prev.flowId ? 'restarted' : null
}
