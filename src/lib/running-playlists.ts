import { isActive, type PlaylistRunner } from './playlist-runner.js';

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
 * The playlist runs of this process, by `<group>/<player>`. Shared by the play routes (which start and stop them) and the library
 * routes (a save of a playlist or a clip a run uses reaches the run, #95).
 */
export class RunningPlaylists {
  private readonly runs = new Map<string, Run>();

  get(key: string): Run | undefined {
    return this.runs.get(key);
  }

  set(key: string, run: Run): void {
    this.runs.set(key, run);
  }

  /** The runs that still own their player. */
  active(): Run[] {
    return [...this.runs.values()].filter((r) => isActive(r.runner.status().state));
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
