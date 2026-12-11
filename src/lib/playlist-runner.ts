/**
 * Plays a playlist on one clip player of a replay flow, by keeping Strom's queue filled.
 *
 * Built against Strom's planned clip queue (ADR-0002, from the Strom author's description, NOT yet in pushed
 * code): `cue` + `play` start the first item, `cue_next` queues the others, and `item_started` and `ended`
 * events carry each item's `client_ref`. Everything specific to Strom's wire format is in `replay-link.ts`;
 * this file only knows the ReplayLink below, so it can be tested without Strom and adjusted in one place.
 */

export type EndAction = 'freeze' | 'loop' | 'live';

/** One item of the queue, as Strom takes it. Times are on the group's axis, nanosecond strings. */
export interface QueueItem {
  /** The TAMS source the item plays from. */
  source: string;
  in: string;
  out: string;
  /** Fraction of real time for this item only. */
  speed: number;
  end_action: EndAction;
  client_ref: string;
}

/** What a clip player reports about itself. `null` when the state does not say. */
export interface ClipPlayerState {
  /** The `client_ref` of the item that is playing. */
  currentRef: string | null;
  /** How many items wait behind the current one. */
  queued: number | null;
  /** The playing speed; 0 when held or frozen. `null` before there is media. */
  speed: number | null;
  /** Where the cursor is (`motion.cursor.at.t`), a nanosecond string on the group's axis. `null` when the state has none. */
  cursor: string | null;
  /** The cue's in and out (`motion.cue.in.t`, `motion.cue.out.t`). */
  cueIn: string | null;
  cueOut: string | null;
  /** Strom is still switching the player to a new source (`pending_source`): it shows its last picture until the new one is decoded. */
  switching?: boolean;
}

export type LinkEvent = { type: 'item_started' | 'ended' | 'source_failed' | 'live'; clientRef: string | null; seq: number | null };

/** The runner's view of one clip player. */
export interface ReplayLink {
  /** Cue the item and hold it. Replaces whatever the player had. */
  cue(item: QueueItem): Promise<void>;
  /** Play the cued item at `speed`. */
  play(speed: number): Promise<void>;
  /** Add an item behind the current one. */
  queue(item: QueueItem): Promise<void>;
  /** Audio on or off (ADR-0018). Optional: a player with no audio command is simply not told. */
  setAudio?(on: boolean): Promise<void>;
  /** Hold the cursor where it is. Keeps the cue and the queue. */
  pause(): Promise<void>;
  /** Go live. Empties the queue. */
  live(): Promise<void>;
  /** Stop where it is: drop the queue and the cue. */
  stop(): Promise<void>;
  state(): Promise<ClipPlayerState>;
  /** Wait until a cue's source is decoded, so a `play` right after starts on the clip's first frame. Gives up quietly after a few seconds. */
  settle?(): Promise<void>;
  /** Events as they come; `onResync` is called when some may have been missed (a reconnect, or Strom saying so). Returns an unsubscribe. */
  subscribe(onEvent: (e: LinkEvent) => void, onResync: () => void): () => void;
}

/** An item of the playlist, resolved from its clip. */
export interface RunnerItem {
  clipId: string;
  name: string;
  source: string;
  inT: string;
  outT: string;
  speed: number;
  /** Audio on or off while this entry plays (ADR-0018). */
  audio: boolean;
}

/** `paused` and `held` are active states: the run is still going, waiting on the operator. */
export type RunnerState = 'running' | 'paused' | 'held' | 'finished' | 'stopped' | 'failed';

/** Whether a run in this state still owns the player. */
export const isActive = (s: RunnerState): boolean => s === 'running' || s === 'paused' || s === 'held';

/** A call that does not fit the run's state (the route answers 409). */
export class RunnerStateError extends Error {}

/** Where the playlist is, in whole wall-clock milliseconds at each entry's own speed. */
export interface Playhead {
  entryElapsedMs: number;
  entryRemainingMs: number;
  playlistRemainingMs: number;
}

export interface RunnerStatus {
  state: RunnerState;
  /** Whether the next entry is queued behind this one (on) or the run holds at each Out (off). */
  autoPlay: boolean;
  /** Position in the playlist of the item playing now, from 0. `null` before the first starts. */
  index: number | null;
  /** Items in the playlist. */
  total: number;
  /** How many items have been sent to Strom and have not started yet. */
  queued: number;
  /** Times the whole playlist has been played through when looping. */
  round: number;
  error?: string;
}

export interface RunnerOptions {
  /** Items kept queued behind the one playing. */
  ahead?: number;
  /** How often to read the state to catch an event that did not arrive, in ms. 0 turns it off. */
  pollMs?: number;
  /** The playlist's end behaviour. `loop` is done here by queueing the first item again; Strom gets `freeze`. */
  endAction?: EndAction;
  /** On (default): queue ahead. Off: cue one entry at a time and hold at its Out until `next()`. */
  autoPlay?: boolean;
  /** Index into `items` of the entry to start with, from 0 (default 0). */
  startIndex?: number;
  onChange?: (status: RunnerStatus) => void;
}

const SEP = '-';

export class PlaylistRunner {
  private readonly ahead: number;
  private readonly pollMs: number;
  private readonly endAction: EndAction;
  private readonly autoPlay: boolean;
  private readonly startIndex: number;
  private readonly runId = Math.random().toString(36).slice(2, 8);
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  /** Number of items sent so far. Item `n` is items[n % length], and its ref is `<run>-<n>`. */
  private sent = 0;
  /** Highest `n` seen starting. */
  private startedN = -1;
  /** The entry (`n`) whose audio was sent last. */
  private audioN = -1;
  private state: RunnerState = 'running';
  private error?: string;
  private busy: Promise<unknown> = Promise.resolve();
  /** Polls in a row that saw the last item frozen with nothing behind it. */
  private idlePolls = 0;
  /** A pause, resume or next is in flight: the poll must not read the state in between. */
  private moving = false;

  constructor(
    private readonly link: ReplayLink,
    private readonly items: RunnerItem[],
    private readonly opts: RunnerOptions = {},
  ) {
    this.ahead = opts.ahead ?? 2;
    this.pollMs = opts.pollMs ?? 1000;
    this.endAction = opts.endAction ?? 'freeze';
    this.autoPlay = opts.autoPlay ?? true;
    this.startIndex = opts.startIndex ?? 0;
  }

  status(): RunnerStatus {
    const total = this.items.length;
    return {
      state: this.state,
      autoPlay: this.autoPlay,
      index: this.startedN >= 0 ? this.startedN % total : null,
      total,
      queued: Math.max(0, this.sent - 1 - this.startedN),
      round: this.startedN >= 0 ? Math.floor(this.startedN / total) : 0,
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Start playing. Resolves once the first item is cued and playing and the queue is filled; rejects if Strom refuses. */
  async start(): Promise<void> {
    if (this.items.length === 0) throw new Error('The playlist has no clips to play.');
    if (!Number.isInteger(this.startIndex) || this.startIndex < 0 || this.startIndex >= this.items.length) throw new Error('The start index is outside the playlist.');
    this.unsubscribe = this.link.subscribe((e) => this.onEvent(e), () => void this.resync());
    try {
      const first = this.itemAt(this.startIndex);
      await this.link.cue(first);
      await this.link.settle?.();
      await this.applyAudio(this.startIndex);
      this.sent = this.startIndex + 1;
      await this.link.play(first.speed);
      this.startedN = this.startIndex; // playing now; its item_started event may or may not come first
      await this.fill();
    } catch (err) {
      this.fail(err);
      throw err;
    }
    if (this.pollMs > 0) this.timer = setInterval(() => void this.resync(), this.pollMs);
  }

  /** Stop playing and clear the player. Safe to call twice. */
  async stop(): Promise<void> {
    if (!isActive(this.state)) return;
    this.state = 'stopped';
    this.cleanup();
    await this.link.stop().catch(() => undefined);
    this.changed();
  }

  /** Hold the current entry where it is, keeping the queue. Only while running. */
  async pause(): Promise<void> {
    if (this.state !== 'running') throw new RunnerStateError(`Cannot pause: the playlist is ${this.state}, not running.`);
    await this.transition(async () => {
      await this.link.pause();
      this.state = 'paused';
    });
  }

  /** Play on from the cursor at the current entry's speed. Only while paused. */
  async resume(): Promise<void> {
    if (this.state !== 'paused') throw new RunnerStateError(`Cannot resume: the playlist is ${this.state}, not paused.`);
    await this.transition(async () => {
      await this.link.play(this.items[this.startedN % this.items.length]!.speed);
      this.idlePolls = 0;
      this.state = 'running';
    });
    void this.fill();
  }

  /** With auto-play off: play the entry after the one held at its Out, or at the end apply the playlist's end action. Only while held. */
  async next(): Promise<void> {
    if (this.state !== 'held') throw new RunnerStateError(`Cannot go to the next entry: the playlist is ${this.state}, not held at an Out.`);
    const n = this.startedN;
    const lastEntry = n % this.items.length === this.items.length - 1;
    await this.transition(async () => {
      if (lastEntry && this.endAction !== 'loop') {
        if (this.endAction === 'live') await this.link.live();
        this.state = 'finished';
        this.cleanup();
        return;
      }
      const it = this.itemAt(n + 1); // loop: the first entry again, whatever the start index was
      await this.link.cue(it);
      await this.link.settle?.();
      await this.applyAudio(n + 1);
      this.sent = n + 2;
      await this.link.play(it.speed);
      this.startedN = n + 1;
      this.idlePolls = 0;
      this.state = 'running';
    }, true);
  }

  /**
   * Where the player is, read from Strom's state now (never from timers), or null when it has no cursor and cue yet,
   * the cue is not one of this run's, or the run is over. The entry's own speed is used: the state's is 0 while paused or held.
   */
  async playhead(): Promise<Playhead | null> {
    if (!isActive(this.state) && this.state !== 'finished') return null;
    let s: ClipPlayerState;
    try {
      s = await this.link.state();
    } catch {
      return null;
    }
    const n = this.parse(s.currentRef);
    if (n === null || s.cursor === null || s.cueIn === null || s.cueOut === null) return null;
    const ms = (from: string, to: string, speed: number) => Math.max(0, Number(BigInt(to) - BigInt(from)) / 1e6 / speed);
    const idx = n % this.items.length;
    const speed = this.items[idx]!.speed;
    const entryElapsed = ms(s.cueIn, s.cursor, speed);
    const entryRemaining = this.state === 'held' || this.state === 'finished' ? 0 : ms(s.cursor, s.cueOut, speed);
    // Later entries up to the last. The last one's out already carries secondsAfter, and so does the cue of the entry playing when it is the last.
    let rest = 0;
    for (let i = idx + 1; i < this.items.length; i++) rest += ms(this.items[i]!.inT, this.items[i]!.outT, this.items[i]!.speed);
    return { entryElapsedMs: Math.round(entryElapsed), entryRemainingMs: Math.round(entryRemaining), playlistRemainingMs: Math.round(entryRemaining + rest) };
  }

  // ---- internals ----

  /** Run a change of state with the poll held off. A refusal by Strom is thrown; with `failRun` it also fails the run (a half-made change of entry cannot be told from a working one). */
  private async transition(change: () => Promise<void>, failRun = false): Promise<void> {
    this.moving = true;
    try {
      await change();
    } catch (err) {
      if (failRun) this.fail(err, true);
      throw err;
    } finally {
      this.moving = false;
    }
    this.changed();
  }

  private hold(): void {
    if (this.state !== 'running') return;
    this.state = 'held';
    this.changed();
  }

  private total(): number {
    return this.endAction === 'loop' ? Infinity : this.items.length;
  }

  private itemAt(n: number): QueueItem {
    const it = this.items[n % this.items.length]!;
    const last = n === this.items.length - 1 && this.endAction !== 'loop';
    return {
      source: it.source,
      in: it.inT,
      out: it.outT,
      speed: it.speed,
      // Only the last item of a playlist that ends may do anything but hold: a runner that falls behind freezes, it never goes live by surprise.
      // With auto-play off it is `next` that goes live, so Strom always holds.
      end_action: this.autoPlay && last && this.endAction === 'live' ? 'live' : 'freeze',
      client_ref: `${this.runId}${SEP}${n}`,
    };
  }

  private parse(ref: string | null): number | null {
    if (!ref?.startsWith(`${this.runId}${SEP}`)) return null; // not ours: another run, or an operator's own cue
    const n = Number(ref.slice(this.runId.length + 1));
    return Number.isInteger(n) ? n : null;
  }

  /** Keep `ahead` items queued behind the one playing. Serialised, so two triggers cannot send the same item twice. */
  private fill(): Promise<void> {
    const run = this.busy.then(async () => {
      while (this.autoPlay && this.state === 'running' && this.sent < this.total() && this.sent - 1 - this.startedN < this.ahead) {
        await this.link.queue(this.itemAt(this.sent));
        this.sent++;
        this.changed();
      }
    });
    this.busy = run.catch(() => undefined);
    return run.catch((err) => this.fail(err));
  }

  private onEvent(e: LinkEvent): void {
    if (this.state !== 'running' || this.moving) return;
    // The player went live by someone else's command (the operator's Back to live): that ends the run, and Strom drops the queue with
    // it, so the items it was about to switch to are not failures. Our own `live` is only sent when the run is not running.
    if (e.type === 'live') {
      this.state = 'stopped';
      this.cleanup();
      this.changed();
      return;
    }
    const n = this.parse(e.clientRef);
    if (n === null) return;
    if (e.type === 'source_failed') {
      this.fail(new Error(`Strom could not switch to the source of item ${(n % this.items.length) + 1} (${this.items[n % this.items.length]!.name}).`));
    } else if (e.type === 'item_started') {
      this.started(n);
    } else if (e.type === 'ended' && !this.autoPlay) {
      if (n === this.startedN) this.hold();
    } else if (e.type === 'ended' && n === this.items.length - 1 && this.endAction !== 'loop' && n >= this.startedN) {
      this.finish();
    }
  }

  /**
   * Tell the player the audio of entry `n`. Best effort: a Strom that does not know the command yet must not stop the playlist.
   * A queued entry cannot carry it, as that would change the audio of the one still playing, so it is sent as the entry starts.
   */
  private async applyAudio(n: number): Promise<void> {
    if (n === this.audioN) return; // an entry's start can be seen twice: by its event and by the state
    this.audioN = n;
    await this.link.setAudio?.(this.items[n % this.items.length]!.audio).catch(() => undefined);
  }

  private started(n: number): void {
    if (n > this.startedN) {
      this.startedN = n;
      void this.applyAudio(n);
    }
    this.changed();
    void this.fill();
  }

  /** Read the state to catch what an event would have said. */
  private async resync(): Promise<void> {
    if (this.state !== 'running' || this.moving) return;
    let s: ClipPlayerState;
    try {
      s = await this.link.state();
    } catch {
      return; // Strom did not answer this time
    }
    if (this.state !== 'running' || this.moving) return; // changed while the state was being read
    const n = this.parse(s.currentRef);
    if (!this.autoPlay) {
      // One entry at a time: a player that is not moving while its entry is still the current one has reached its Out and the event was missed.
      const idle = (s.speed === 0 || s.speed === null) && (s.currentRef === null || n === this.startedN);
      this.idlePolls = idle ? this.idlePolls + 1 : 0;
      if (this.idlePolls >= 2) {
        this.idlePolls = 0;
        this.hold();
      }
      return;
    }
    if (n !== null && n > this.startedN) this.started(n);
    else void this.fill();
    // The last item sent, nothing behind it, and the player not moving, twice in a row: it ended and the event was missed.
    // (A held cue may still name the last item, or the player may hold none; either way it is idle.)
    const last = this.items.length - 1;
    const idle = s.queued === 0 && (s.speed === 0 || s.speed === null) && (s.currentRef === null || this.parse(s.currentRef) === last);
    this.idlePolls = idle && this.sent >= this.total() && this.startedN >= last ? this.idlePolls + 1 : 0;
    if (this.idlePolls >= 2) this.finish();
  }

  private finish(): void {
    if (this.state !== 'running') return;
    this.state = 'finished';
    this.cleanup();
    this.changed();
  }

  private fail(err: unknown, anyActive = false): void {
    if (this.state !== 'running' && !(anyActive && isActive(this.state))) return;
    this.state = 'failed';
    this.error = err instanceof Error ? err.message : String(err);
    this.cleanup();
    this.changed();
  }

  private cleanup(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private changed(): void {
    this.opts.onChange?.(this.status());
  }
}
