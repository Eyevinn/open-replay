import { baseGroupOf } from './replay-flow.js';
import type { PlaylistRunner } from './playlist-runner.js';

/** A playlist run on one clip player: the runner, the playlist it plays and the clips the playlist named that no longer exist. */
export interface RunnerEntry {
  runner: PlaylistRunner;
  playlistId: string;
  skipped: string[];
}

/**
 * The playlist runners of one API, in memory, keyed `<physical group>/<player>`. Shared by the playlist routes and by the routes that stop or
 * start a replay, so that a replay that is gone does not leave a runner that says `running`.
 */
export class RunnerRegistry {
  readonly entries = new Map<string, RunnerEntry>();

  /** Stop and forget every runner of a replay's groups (`a` and `b`). A runner that cannot be stopped (its flow is gone) is forgotten all the same. */
  async clearReplay(base: string): Promise<void> {
    for (const [key, entry] of [...this.entries]) {
      if (baseGroupOf(key.split('/')[0]!) !== base) continue;
      this.entries.delete(key);
      await entry.runner.stop().catch(() => undefined);
    }
  }
}

const registries = new WeakMap<object, RunnerRegistry>();
/** The registry of this API: one per `Services` object, which every route of an app shares. */
export function runnersOf(services: object): RunnerRegistry {
  let r = registries.get(services);
  if (!r) registries.set(services, (r = new RunnerRegistry()));
  return r;
}
