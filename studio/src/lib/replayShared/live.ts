import { ApiError } from '../api'
import type { Command, CommandResult } from '../replayV3/types'
import { result } from '../replayV3/normalize'
import { openSocketFor } from './client'
import { SharedCommandError, type Screen } from './state'

const PRV_SUFFIX = /-prv$/

/** The replay set and the screen a group id addresses: a replay's own id is PGM's flow, `<id>-prv` is PRV's (ADR-0013). */
export const screenOfGroup = (groupId: string): { replayId: string; screen: Screen } =>
  PRV_SUFFIX.test(groupId) ? { replayId: groupId.replace(PRV_SUFFIX, ''), screen: 'prv' } : { replayId: groupId, screen: 'pgm' }

/** A refusal over the socket looks like the refusal of the REST route: an `ApiError` with its status and message, so every caller's toast reads the same. */
const asApiError = (e: unknown) => (e instanceof SharedCommandError ? new ApiError(e.message, e.status) : e)

/**
 * Run a live command over the replay's socket when it is open: `null` when it is not (the caller then does the REST call, as before the socket).
 * A command is never sent twice: one that was refused or lost over the socket is not retried over REST.
 */
export function overSocket<T>(replayId: string, cmd: string, args: Record<string, unknown> = {}): Promise<T> | null {
  const socket = openSocketFor(replayId)
  if (!socket) return null
  return socket.command(cmd, args).then((r) => r as T, (e: unknown) => Promise.reject(asApiError(e)))
}

/** Like `overSocket`, for a group id (PGM's or PRV's flow): the command is for that group's screen. */
export function overSocketForGroup<T>(groupId: string, cmd: string, args: Record<string, unknown> = {}): Promise<T> | null {
  const { replayId, screen } = screenOfGroup(groupId)
  return overSocket<T>(replayId, cmd, { screen, ...args })
}

/** Transport commands that the socket carries (the others stay on Strom's own replay socket). */
const TRANSPORT = new Set(['play', 'pause', 'live', 'seek', 'jog', 'uncue', 'cue'])

/**
 * The route a `ReplayV3Client` takes for the player on a screen's bus: its transport commands go over the shared socket while it is open, and
 * `null` (send as before, to Strom) for every other command and while it is not. A refusal throws what the direct send throws.
 */
export function transportRoute(replayId: string, screen: Screen): (cmd: Command) => Promise<CommandResult> | null {
  return (cmd) => {
    if (!TRANSPORT.has(cmd.cmd)) return null
    const { cmd: name, ...fields } = cmd
    const sent = overSocket<unknown>(replayId, name, { screen, ...fields })
    return sent && sent.then(result)
  }
}
