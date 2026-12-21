import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { ReplayStateClient } from './client'
import type { SharedView } from './state'

/** One socket client for the life of the component, closed when it goes. */
export function useReplayShared(replayId: string): ReplayStateClient {
  const client = useMemo(() => new ReplayStateClient({ replayId }), [replayId])
  useEffect(() => {
    client.start()
    return () => client.dispose()
  }, [client])
  return client
}

export const useSharedView = (client: ReplayStateClient): SharedView => useSyncExternalStore(client.subscribe, client.getView)
