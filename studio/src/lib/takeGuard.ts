/** The longest a Take may keep its button disabled, in ms. The API gives up on Strom after 10 s; this is a little more, so the API's own answer arrives first. */
export const TAKE_LIMIT_MS = 12_000

/**
 * Run a Take so that the button can never stay disabled: `setBusy(false)` is called when the Take ends, when it fails, and at the latest after
 * `limitMs` whatever happens (a request that never answers). A failure, or running out of time, is passed to `onError` with a message.
 * Answers true when the Take went through.
 */
export async function guardedTake(action: () => Promise<unknown>, h: { setBusy: (busy: boolean) => void; onError: (message: string) => void; limitMs?: number }): Promise<boolean> {
  const limit = h.limitMs ?? TAKE_LIMIT_MS
  h.setBusy(true)
  let timer: ReturnType<typeof setTimeout> | undefined
  const out = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The Take did not finish within ${Math.round(limit / 1000)} s.`)), limit)
  })
  try {
    await Promise.race([action(), out])
    return true
  } catch (e) {
    h.onError(`Could not Take: ${e instanceof Error ? e.message : String(e)}`)
    return false
  } finally {
    clearTimeout(timer)
    h.setBusy(false)
  }
}
