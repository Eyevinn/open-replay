import type { Mode } from './replay-state.js';

/**
 * Which clip each clip player holds (ADR-0025). The id travels with the cue: this API is told it and keeps it here; it is never sent to Strom and
 * never worked out from a cue's In. In memory, keyed `<flow id>/<Strom group>`.
 */
interface Held {
  clipId: string;
  /** The In sent with the cue (ns), when it was given as a time: used only to tell that the player no longer holds THAT cue. */
  inT: string | null;
  /** The player has reported the cue: from now on a reading without it means it is gone. Before that, a reading may be older than the cue. */
  seen: boolean;
}

export class ClipsOnPlayers {
  private readonly held = new Map<string, Held>();
  private readonly listeners = new Set<() => void>();

  get(key: string): string | null {
    return this.held.get(key)?.clipId ?? null;
  }

  /** The player was given a cue: of `clipId`, or (null) of no clip, or it went back to live or was uncued. */
  put(key: string, clipId: string | null, inT: string | null = null): void {
    const before = this.held.get(key);
    if (clipId === null) this.held.delete(key);
    else this.held.set(key, { clipId, inT, seen: before !== undefined && before.clipId === clipId && before.inT === inT && before.seen });
    if ((before?.clipId ?? null) !== clipId) this.changed();
  }

  /**
   * A reading of the player, which catches what did not come through this API (a cue or uncue sent straight to Strom, an end action of `live`):
   * the clip is dropped when the player reaches live, or no longer shows the cue it was seen with. `before` is the state of the reading before,
   * undefined for the first one of a socket. While a playlist run `owned` the player its entries come one after the other: only live drops then.
   */
  read(key: string, reading: { state: Mode['state']; cueIn: string | null }, before: Mode['state'] | undefined, owned: boolean): void {
    const held = this.held.get(key);
    // No state: no media yet, which says nothing unless the cue was there before.
    if (!held || (reading.state === null && !held.seen)) return;
    if (held.inT !== null && reading.cueIn === held.inT) {
      held.seen = true;
      return;
    }
    const reachedLive = reading.state === 'live' && before !== 'live';
    const gone = !owned && held.inT !== null && (held.seen || before === undefined);
    if (reachedLive || gone) this.put(key, null);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const l of [...this.listeners]) l();
  }
}

export const playerKey = (flowId: string, group: string) => `${flowId}/${group}`;

const registries = new WeakMap<object, ClipsOnPlayers>();
/** The clips on this API's players: one per `Services` object, which the hub and the routes that cue share. */
export function clipsOnPlayersOf(services: object): ClipsOnPlayers {
  let r = registries.get(services);
  if (!r) registries.set(services, (r = new ClipsOnPlayers()));
  return r;
}
