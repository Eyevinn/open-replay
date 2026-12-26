import { useEffect, useState } from 'react'
import { libraryApi } from '../lib/libraryApi'
import { TRANSITION_NOTE } from './transitionFieldsModel'
import { VIDEO_NOTE } from './videoTransitionModel'

/** `note`, or null. Only when the API says Strom does not have the transitions: not while asking, nor when it cannot be asked. */
function useNoteWithout(support: () => Promise<{ transitions: boolean }>, note: string): string | null {
  const [without, setWithout] = useState(false)
  useEffect(() => {
    let gone = false
    support()
      .then((s) => !gone && setWithout(s?.transitions === false))
      .catch(() => undefined)
    return () => {
      gone = true
    }
  }, [support])
  return without ? note : null
}

/** The note that the sound plays without transitions (#311). */
export const useTransitionNote = () => useNoteWithout(libraryApi.audioTransitionSupport, TRANSITION_NOTE)

/** The note that the picture cuts between the clips (#332). */
export const useVideoTransitionNote = () => useNoteWithout(libraryApi.videoTransitionSupport, VIDEO_NOTE)
