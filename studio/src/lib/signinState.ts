// What is on screen when the whole page has to go through the platform's sign-in, so it can be put back afterwards (#188). Kept in `sessionStorage`
// (this tab only), used once, then cleared. Only the route and the Next position of each open playlist: marks, clips and playlists are loaded from the API again,
// and the open tab and the selected playlist already come back from `localStorage`. Nothing here sends anything to the backend.

const KEY = 'open-replay-signin-state'

interface Snapshot {
  /** The address hash, for example `#/replay/g-1` or a popped-out panel `#/replay/g-1/marks`. */
  route: string
  /** The Next position of each playlist that has one, by playlist id (null: after the last entry). */
  nexts: Record<string, number | null>
}

type NextSource = () => Record<string, number | null>
const sources = new Set<NextSource>()

/** A playlist controller tells where its Next pointers are, for as long as it is mounted. Returns the way to stop. */
export function registerNextSource(source: NextSource): () => void {
  sources.add(source)
  return () => { sources.delete(source) }
}

/** Write the current route and the Next positions to `sessionStorage`. Never throws: a page that cannot save still goes to the sign-in. */
export function saveSignInState(): void {
  try {
    const nexts: Snapshot['nexts'] = {}
    for (const source of sources) Object.assign(nexts, source())
    const snapshot: Snapshot = { route: window.location.hash, nexts }
    sessionStorage.setItem(KEY, JSON.stringify(snapshot))
  } catch {
    // storage full or blocked: what was on screen is just not restored
  }
}

let loaded = false
let route: string | null = null
let nexts: Record<string, number | null> = {}

/** Read the snapshot once and clear it from storage; later calls use what that read found. */
function load(): void {
  if (loaded) return
  loaded = true
  try {
    const text = sessionStorage.getItem(KEY)
    if (text === null) return
    sessionStorage.removeItem(KEY)
    const s = JSON.parse(text) as Partial<Snapshot>
    if (typeof s.route === 'string' && /^#\/[^\s]{0,500}$/.test(s.route)) route = s.route
    if (s.nexts && typeof s.nexts === 'object') {
      for (const [id, n] of Object.entries(s.nexts)) if (n === null || (typeof n === 'number' && Number.isInteger(n) && n >= 0)) nexts[id] = n
    }
  } catch {
    // unreadable: ignore it
  }
}

/** The route that was on screen before the sign-in, once; null when there is none. */
export function takeRestoredRoute(): string | null {
  load()
  const r = route
  route = null
  return r
}

/** The Next position saved for a playlist, once; `undefined` when there is none. */
export function takeRestoredNext(playlistId: string): number | null | undefined {
  load()
  if (!(playlistId in nexts)) return undefined
  const n = nexts[playlistId]
  delete nexts[playlistId]
  return n
}

/** For tests: forget what was read, so the next read goes to storage again. */
export function resetSignInState(): void {
  loaded = false
  route = null
  nexts = {}
  sources.clear()
}
