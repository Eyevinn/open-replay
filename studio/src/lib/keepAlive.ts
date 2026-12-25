import { api } from './api'

/** The platform's service token lasts 60 minutes and the platform's own pages renew it every 45 (#188). */
export const KEEP_ALIVE_MS = 45 * 60_000

/**
 * Keep the sign-in alive while the Studio is open: `GET /api/v1/reauth` straight away, then every 45 minutes and when the tab becomes visible again (at most once per interval).
 * The API answers `{ renewed: false }` when it has nothing to renew, and the Studio then behaves as before. A failed call changes nothing on screen, except a 401,
 * which `api` notes as signed out (#325). A redirect
 * answer (the sign-in has run out) goes through `api`, which saves what is on screen and sends the page through the sign-in, with its one-attempt-a-minute guard.
 * The first call is at the start because the sign-in may be older than the page: counted from the page load, the first renewal can come too late (#325).
 * It sends no playback or playlist command. Returns the way to stop it: the timer and the listener are removed.
 */
export function startKeepAlive(): () => void {
  let last = 0
  const ping = () => {
    last = Date.now()
    api<{ renewed: boolean }>('/reauth').catch(() => {})
  }
  ping()
  const timer = setInterval(ping, KEEP_ALIVE_MS)
  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - last >= KEEP_ALIVE_MS) ping()
  }
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
