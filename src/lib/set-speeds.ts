import type { Side } from './replay-flow.js';
import type { Mode } from './replay-state.js';

/**
 * The set speed of each group of each replay (ADR-0025): the speed the dial is set to, not how fast the player runs. A factor, 1 by default,
 * negative backwards. In memory, last writer wins. It is held by group (side), so it goes with the group to the other screen on a Take.
 */
export class SetSpeeds {
  private readonly values = new Map<string, number>();
  /** The last state each group's player was seen in, to tell when it REACHES live. */
  private readonly seen = new Map<string, Mode['state']>();

  get(base: string): Record<Side, number> {
    return { a: this.values.get(`${base}/a`) ?? 1, b: this.values.get(`${base}/b`) ?? 1 };
  }

  /** `watched`: the player is being followed now. When it is not, what was last seen of it is too old to tell that it reaches live later. */
  set(base: string, side: Side, speed: number, watched: boolean): void {
    this.values.set(`${base}/${side}`, speed);
    if (!watched) this.seen.delete(`${base}/${side}`);
  }

  /** A reading of the group's player: going from playing or paused to live puts the set speed back to 1. An unknown state says nothing. */
  note(base: string, side: Side, state: Mode['state']): void {
    if (state === null) return;
    const key = `${base}/${side}`;
    const before = this.seen.get(key);
    this.seen.set(key, state);
    if (state === 'live' && before !== undefined && before !== 'live') this.values.delete(key);
  }

  /** The replay was stopped or started: both groups are at 1 again. */
  reset(base: string): void {
    for (const side of ['a', 'b']) {
      this.values.delete(`${base}/${side}`);
      this.seen.delete(`${base}/${side}`);
    }
  }
}

const registries = new WeakMap<object, SetSpeeds>();
/** The set speeds of this API: one per `Services` object, which the hub and the routes that start and stop replays share. */
export function setSpeedsOf(services: object): SetSpeeds {
  let r = registries.get(services);
  if (!r) registries.set(services, (r = new SetSpeeds()));
  return r;
}
