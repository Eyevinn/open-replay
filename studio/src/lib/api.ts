/**
 * The Open Replay API. The studio holds no keys: the API reads the store and drives Strom for it. A production build is served by the API
 * itself (ADR-0010), so it calls its own origin (empty address); `pnpm dev` talks to the API on port 3100. `OPEN_REPLAY_API_URL` overrides both.
 */
export const API_URL = ((import.meta.env.OPEN_REPLAY_API_URL as string | undefined) ?? (import.meta.env.PROD ? '' : 'http://localhost:3100')).replace(/\/+$/, '')

/** An error reply from the API, with its HTTP status. */
export class ApiError extends Error {
  /** `body` is the whole reply, for a caller that needs more than the message (a refused start carries its report). */
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message)
  }
}

const SIGNIN_KEY = 'open-replay-signin'
/** How long after a sign-in redirect another one is not tried: a gate that still redirects would otherwise loop the page. */
const SIGNIN_WINDOW_MS = 60_000

/** Send the whole page through the API's sign-in address: a sign-in gate in front of the API answers a script request with a redirect it cannot follow. */
function signIn(): boolean {
  try {
    const last = Number(sessionStorage.getItem(SIGNIN_KEY) ?? 0)
    if (Date.now() - last < SIGNIN_WINDOW_MS) return false
    sessionStorage.setItem(SIGNIN_KEY, String(Date.now()))
  } catch {
    return false
  }
  location.assign(`${API_URL}/api/v1/signin`)
  return true
}

/** GET or send JSON to the API, and turn an error reply into a thrown message. */
export async function api<T>(path: string, init?: { method?: string; json?: unknown; signal?: AbortSignal }): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method: init?.method ?? 'GET',
    // A redirect is not followed: it is a sign-in gate, and the page goes through it as a whole (see `signIn`).
    redirect: 'manual',
    signal: init?.signal,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
  })
  if (res.type === 'opaqueredirect') {
    // The page is leaving for the sign-in; a call waits for it rather than failing in front of the operator. Where it cannot (it just tried), it says so.
    if (signIn()) return new Promise<T>(() => {})
    throw new ApiError('You are not signed in. Open the address of this Studio again, or sign in at the platform and reload.', 401)
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
  if (!res.ok) throw new ApiError(body.message ?? body.error ?? `${res.status} ${res.statusText}`, res.status, body)
  return body as T
}
