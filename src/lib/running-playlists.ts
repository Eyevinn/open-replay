import { isActive, type PlaylistRunner } from './playlist-runner.js';
import { baseGroupOf } from './replay-flow.js';

/** A playlist run on one clip player, as the routes see it. */
export interface Run {
  runner: PlaylistRunner;
  playlistId: string;
  /** Clips the playlist names that no longer exist; they are left out. */
  skipped: string[];
  /** The clips the run's entries use now. */
  clipIds: Set<string>;
  /** Read the playlist and its clips again and hand the list to the runner, which rebuilds its queue. */
  refresh(): Promise<void>;
}

/**
 * The playlist runs of this process, by `<physical group>/<player>`. Shared by the play routes (which start and stop them), the library
 * routes (a save of a playlist or a clip a run uses reaches the run, #95) and the routes that stop or start a replay (a replay that is
 * gone does not leave a run that says `running`).
 */
export class RunningPlaylists {
  readonly entries = new Map<string, Run>();
  private readonly listeners = new Set<() => void>();

  /** Hear that a run was added, removed or changed its state or entry. Returns the function that stops it. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** A run changed: its runner's `onChange` calls this. */
  changed(): void {
    for (const l of [...this.listeners]) l();
  }

  get(key: string): Run | undefined {
    return this.entries.get(key);
  }

  set(key: string, run: Run): void {
    this.entries.set(key, run);
    this.changed();
  }

  delete(key: string): void {
    this.entries.delete(key);
    this.changed();
  }

  /** The runs that still own their player. */
  active(): Run[] {
    return [...this.entries.values()].filter((r) => isActive(r.runner.status().state));
  }

  /** Stop and forget every run of a replay's groups (`a` and `b`). A runner that cannot be stopped (its flow is gone) is forgotten all the same. */
  async clearReplay(base: string): Promise<void> {
    for (const [key, entry] of [...this.entries]) {
      if (baseGroupOf(key.split('/')[0]!) !== base) continue;
      this.delete(key);
      await entry.runner.stop().catch(() => undefined);
    }
  }

  /** Active runs of a playlist whose playing entry is not among `entryIds`: that save would remove an entry that is on air. */
  blockedBy(playlistId: string, entryIds: string[]): Run | undefined {
    return this.active().find((r) => {
      if (r.playlistId !== playlistId) return false;
      const playing = r.runner.playingEntry();
      return playing !== null && !entryIds.includes(playing.entryId);
    });
  }

  /** An active run whose playing entry is of this clip. */
  playingClip(clipId: string): Run | undefined {
    return this.active().find((r) => r.runner.playingEntry()?.clipId === clipId);
  }

  /** Hand the saved playlist, or a saved clip, to every active run that uses it. A run that cannot take it fails and says so in its status; the save itself stands. */
  async refresh(by: { playlistId: string } | { clipId: string }): Promise<void> {
    const hit = this.active().filter((r) => ('playlistId' in by ? r.playlistId === by.playlistId : r.clipIds.has(by.clipId)));
    await Promise.all(hit.map((r) => r.refresh().catch(() => undefined)));
  }
}
