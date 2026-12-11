/**
 * Whether a Take of THIS page is in flight or has just returned. The page's status polls can see the swap before the Take's own answer
 * has been handled; that must not read as "swapped by a Take from somewhere else".
 */
let inFlight = 0
let lastEnd = -Infinity

/** How long after a Take has returned a poll's report of the swap still counts as ours, in ms. */
export const OWN_TAKE_GRACE_MS = 5_000

export const beginOwnTake = () => void inFlight++
export const endOwnTake = () => {
  inFlight = Math.max(0, inFlight - 1)
  lastEnd = Date.now()
}
export const ownTakeActive = () => inFlight > 0 || Date.now() - lastEnd < OWN_TAKE_GRACE_MS
/** Tests only. */
export const resetOwnTake = () => {
  inFlight = 0
  lastEnd = -Infinity
}
