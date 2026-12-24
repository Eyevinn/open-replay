import { useEffect, useState } from 'react'
import { libraryApi } from '../lib/libraryApi'
import { TRANSITION_NOTE } from './transitionFieldsModel'

/** The note that the sound plays without transitions, or null. Only when the API says Strom does not have them (#311): not while asking, nor when it cannot be asked. */
export function useTransitionNote(): string | null {
  const [without, setWithout] = useState(false)
  useEffect(() => {
    let gone = false
    libraryApi
      .audioTransitionSupport()
      .then((s) => !gone && setWithout(s?.transitions === false))
      .catch(() => undefined)
    return () => {
      gone = true
    }
  }, [])
  return without ? TRANSITION_NOTE : null
}
