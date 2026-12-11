import { RunningPlaylists } from './running-playlists.js';

export type { Run as RunnerEntry } from './running-playlists.js';
/** The playlist runs of one API. One class since the merge of #95's `RunningPlaylists` with ADR-0019's registry. */
export { RunningPlaylists as RunnerRegistry };

const registries = new WeakMap<object, RunningPlaylists>();
/** The runs of this API: one per `Services` object, which every route of an app shares. */
export function runnersOf(services: object): RunningPlaylists {
  let r = registries.get(services);
  if (!r) registries.set(services, (r = new RunningPlaylists()));
  return r;
}
