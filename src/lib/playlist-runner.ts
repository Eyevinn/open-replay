/**
 * Plays a playlist on one clip player of a replay flow, by keeping Strom's queue filled.
 *
 * Built against Strom's planned clip queue (ADR-0002, from the Strom author's description, NOT yet in pushed
 * code): `cue` + `play` start the first item, `cue_next` queues the others, and `item_started` and `ended`
 * events carry each item's `client_ref`. Everything specific to Strom's wire format is in `replay-link.ts`;
 * this file only knows the ReplayLink below, so it can be tested without Strom and adjusted in one place.
 *
 * A running playlist takes edits (#95): the runner holds the playlist as a list of entries, each with a stable `entryId`, and
 * `update` swaps the list while the run goes on. The entry playing is tracked by its id and is never interrupted; what is queued
 * behind it is cleared (`clear_queue`) and rebuilt from the new list. Entries above the playing one in the list are passed for
 * this pass; with `loop`, the end of the list starts a new pass from the top of the list as it is then.
 *
 * Sound between entries (#311): on a Strom that has transitions, a run with auto-play on sends each queued entry's transition with it and the
 * playlist's fades with the first and last. A Strom that takes a clip's own audio tracks gets them with each clip; else they are set as it starts.
 *
 * Picture between entries (#332, ADR-0027): the video transitions and video fades go the same way, on a Strom that has them. Strom works out how
 * long each transition really gets, so only the settings are sent.
 */

import type { AudioTransition, VideoTransition } from '../db/library-types.js';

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
  /** The entry's audio tracks, heard from its start (`[]` is silent). Left out: the group's choice. */
  audio_tracks?: number[];
  /** How the sound goes into this item from the one before it. */
  transition?: TransitionSettings;
  /** The playlist's fade-in, on the first item of a run. */
  fadeInMs?: number;
  /** The playlist's fade-out, on its last item. */
  fadeOutMs?: number;
  /** How the picture goes into this item from the one before it. Left out: a cut. */
  videoTransition?: VideoTransitionSettings;
  /** The playlist's video fade-in, on the first item of a run. */
  videoFadeIn?: VideoFade;
  /** The playlist's video fade-out, on its last item. */
  videoFadeOut?: VideoFade;
}

export type VideoTransitionSettings = Pick<VideoTransition, 'type' | 'durationMs' | 'alignment' | 'curve' | 'fadeColour' | 'wipeDirection'>;

/** A fade of the picture from or to a colour (`#rrggbb`). A duration of 0 is off. */
export interface VideoFade {
  durationMs: number;
  color: string;
}

export type TransitionSettings = Pick<AudioTransition, 'type' | 'durationMs' | 'alignment' | 'offsetMs' | 'curve'>;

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
  /** The picture going out (`on_air.at.t`), a nanosecond string on the group's axis. `null` until a picture went out. */
  onAirAt?: string | null;
}

export type LinkEvent = { type: 'item_started' | 'ended' | 'source_failed' | 'live'; clientRef: string | null; seq: number | null; /** Strom's reason on a `source_failed`. */ error?: string };

/** The runner's view of one clip player. */
export interface ReplayLink {
  /** Cue the item and hold it. Replaces whatever the player had. */
  cue(item: QueueItem): Promise<void>;
  /**
   * Play the cued item at `speed`. With `endAction` and `clientRef` the cue's end action is changed and the entry keeps its name, without moving
   * the cue or the cursor (Strom's `play` keeps both). Without them the cue is as it was.
   */
  play(speed: number, change?: { endAction?: EndAction; clientRef?: string }): Promise<void>;
  /** Add an item behind the current one. With `replace`, what was queued is dropped first, in the same command. */
  queue(item: QueueItem, opts?: { replace?: boolean }): Promise<void>;
  /** Audio on or off (ADR-0018), with the channels to play (ADR-0022; left out: all). Optional: a player with no audio command is simply not told. */
  setAudio?(on: boolean, channels?: number[]): Promise<'on-off' | void>;
  /** Empty the queue behind the current item. The item playing goes on to its out point and its end action. */
  clearQueue(): Promise<void>;
  /** Hold the cursor where it is. Keeps the cue and the queue. */
  pause(): Promise<void>;
  /** Go live. Empties the queue. */
  live(): Promise<void>;
  /** Stop where it is: drop the queue and the cue. */
  stop(): Promise<void>;
  state(): Promise<ClipPlayerState>;
  /** Wait until a cue's source is decoded, so a `play` right after starts on the clip's first frame. Gives up quietly after a few seconds. */
  settle?(): Promise<void>;
  /** Wait until the cue just sent shows its first frame (no switch pending, the cue's reference held, the picture on air at its `in`). Resolves true when it does, false when the wait ran out. */
  awaitCue?(item: QueueItem): Promise<boolean>;
  /** Events as they come; `onResync` is called when some may have been missed (a reconnect, or Strom saying so). Returns an unsubscribe. */
  subscribe(onEvent: (e: LinkEvent) => void, onResync: () => void): () => void;
}

/** `outT` (ns, decimal string) plus `seconds`, in BigInt so no precision is lost. */
export const later = (outT: string, seconds: number): string => (BigInt(outT) + BigInt(Math.round(seconds * 1e9))).toString();

/** An entry of the playlist, resolved from its clip. */
export interface RunnerItem {
  /** The entry's id: stable, unique within the playlist, survives a reorder. */
  entryId: string;
  /** A run never cues an entry that is not enabled. */
  enabled: boolean;
  clipId: string;
  name: string;
  source: string;
  /** The TAMS flow the entry plays from, when the loader knows it (an export looks for the cause of a failure in its recording). */
  streamId?: string;
  inT: string;
  outT: string;
  /** The speed it plays at: the entry's own, else its clip's. */
  speed: number;
  /** Audio on or off while this entry plays (ADR-0018). */
  audio: boolean;
  /** The camera's channels this entry plays (ADR-0022), resolved by the loader. Left out: all of them. An empty list is silent. */
  audioChannels?: number[];
  /** Set by the loader when `audioChannels` is every channel the camera has now: the entry is then not a selection that a later reset must undo (ADR-0022 decision 4). */
  allChannels?: boolean;
  /** How the sound goes into this entry (#308), resolved by the loader. Left out: a plain cut. */
  transition?: TransitionSettings;
  /** How the picture goes into this entry (#330), resolved by the loader. Left out: a cut. */
  videoTransition?: VideoTransitionSettings;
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
  /** The `entryId` of the entry playing now. `null` before the first starts. */
  entryId: string | null;
  /** Position in the current list of the entry playing now, from 0. `null` before the first starts. */
  index: number | null;
  /** Enabled entries in the playlist. */
  total: number;
  /** How many items have been sent to Strom and have not started yet. */
  queued: number;
  /** The pass the entry playing belongs to, from 0: it goes up each time a looping playlist starts again. */
  round: number;
  error?: string;
}

export interface RunnerOptions {
  /** Where debug lines go (an ignored `source_failed`). Nowhere when absent. */
  debug?: (message: string) => void;
  /** Where a warning goes (an audio command Strom refused). Falls back to `debug`, and nowhere when both are absent. */
  warn?: (message: string) => void;
  /** Items kept queued behind the one playing. */
  ahead?: number;
  /** How often to read the state to catch an event that did not arrive, in ms. 0 turns it off. */
  pollMs?: number;
  /** The playlist's end behaviour. `loop` is done here by queueing the first entry again; Strom gets `freeze`. */
  endAction?: EndAction;
  /** On (default): queue ahead. Off: cue one entry at a time and hold at its Out until `next()`. */
  autoPlay?: boolean;
  /** Index into the list of the entry to start with, from 0 (default 0). A disabled entry is passed over to the next enabled one. */
  startIndex?: number;
  /** Seconds added after the out point of whichever enabled entry is last when it is queued. */
  secondsAfter?: number;
  /** Strom has `audio_transitions`: send the entries' transitions and the playlist fades, when auto-play is on. */
  transitions?: boolean;
  /** Strom has `clip_audio_tracks`: send each entry's audio tracks with its clip, and no `audio` command when it starts. */
  clipTracks?: boolean;
  /** The playlist fade-in at the start of the run, ms (0 is off). */
  fadeInMs?: number;
  /** The playlist fade-out at its end, ms (0 is off). Never across a loop. */
  fadeOutMs?: number;
  /** Strom has `video_transitions`: send the entries' video transitions and the playlist's video fades, when auto-play is on. */
  videoTransitions?: boolean;
  /** The playlist video fade-in at the start of the run. */
  videoFadeIn?: VideoFade;
  /** The playlist video fade-out at its end. Never across a loop. */
  videoFadeOut?: VideoFade;
  onChange?: (status: RunnerStatus) => void;
}

const SEP = '-';

/** An item sent to Strom, and the pass it belongs to. */
interface Sent {
  entryId: string;
  pass: number;
  item: QueueItem;
  /** The entry's audio when it was sent; the list as it is when the entry starts wins (ADR-0018). */
  audio: boolean;
  audioChannels?: number[] | undefined;
}

export class PlaylistRunner {
  private readonly ahead: number;
  private readonly pollMs: number;
  /** The playlist's end behaviour. Changes while the run goes on (ADR-0016): `update` sets it. */
  private endAction: EndAction;
  private readonly autoPlay: boolean;
  private readonly startIndex: number;
  private readonly secondsAfter: number;
  /** Whether this run sends transitions and playlist fades. */
  private readonly transitions: boolean;
  private readonly clipTracks: boolean;
  /** The playlist fade-out as saved now: `update` sets it. */
  private fadeOutMs: number;
  /** Whether this run sends video transitions and video fades. */
  private readonly videoTransitions: boolean;
  /** The playlist video fade-out as saved now: `update` sets it. */
  private videoFadeOut: VideoFade | undefined;
  private readonly runId = Math.random().toString(36).slice(2, 8);
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  /** The entry playing now. */
  private playing: Sent | null = null;
  /** Sent to Strom, not started yet, in order. */
  private queued: Sent[] = [];
  /** The entry and pass (`<pass>-<entryId>`) whose audio was sent last. */
  private audioOf: string | null = null;
  /** Whether the last audio command this run sent left the group on less than all channels (silent, or a subset): `resetAudio` undoes it. */
  private partialAudio = false;
  private state: RunnerState = 'running';
  private error?: string;
  private busy: Promise<unknown> = Promise.resolve();
  /** Operations in the `busy` chain that are not done: while there are, an empty queue is not a sign of anything. */
  private inflight = 0;
  /** Polls in a row that saw the playing entry frozen with nothing behind it. */
  private idlePolls = 0;
  /** A pause, resume, next or rescue is in flight: the poll must not read the state in between. */
  private moving = false;
  private items: RunnerItem[];

  constructor(
    private readonly link: ReplayLink,
    items: RunnerItem[],
    private readonly opts: RunnerOptions = {},
  ) {
    this.items = items;
    this.ahead = opts.ahead ?? 2;
    this.pollMs = opts.pollMs ?? 1000;
    this.endAction = opts.endAction ?? 'freeze';
    this.autoPlay = opts.autoPlay ?? true;
    this.startIndex = opts.startIndex ?? 0;
    this.secondsAfter = opts.secondsAfter ?? 0;
    this.transitions = this.autoPlay && (opts.transitions ?? false);
    this.clipTracks = opts.clipTracks ?? false;
    this.fadeOutMs = opts.fadeOutMs ?? 0;
    this.videoTransitions = this.autoPlay && (opts.videoTransitions ?? false);
    this.videoFadeOut = opts.videoFadeOut;
  }

  status(): RunnerStatus {
    const at = this.playing ? this.items.findIndex((i) => i.entryId === this.playing!.entryId) : -1;
    return {
      state: this.state,
      autoPlay: this.autoPlay,
      entryId: this.playing?.entryId ?? null,
      index: at >= 0 ? at : null,
      total: this.items.filter((i) => i.enabled).length,
      queued: this.queued.length,
      round: this.playing?.pass ?? 0,
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** The cue of the entry playing now: its clip and In, and which entry of which pass it is. Null before the first starts. */
  playingCue(): { key: string; clipId: string; inT: string } | null {
    const p = this.playing;
    const clipId = this.playingEntry()?.clipId;
    return p && clipId !== undefined ? { key: `${p.pass}-${p.entryId}`, clipId, inT: p.item.in } : null;
  }

  /** The entry playing now and its clip, or null before the first starts. */
  playingEntry(): { entryId: string; clipId: string } | null {
    const p = this.playing;
    if (!p) return null;
    const it = this.items.find((i) => i.entryId === p.entryId);
    return it ? { entryId: it.entryId, clipId: it.clipId } : null;
  }

  /** Start playing. Resolves once the first item is cued and playing and the queue is filled; rejects if Strom refuses. */
  async start(): Promise<void> {
    if (this.items.every((i) => !i.enabled)) throw new Error('The playlist has no clips to play.');
    if (!Number.isInteger(this.startIndex) || this.startIndex < 0 || this.startIndex >= this.items.length) throw new Error('The start index is outside the playlist.');
    const first = this.items.findIndex((i, at) => at >= this.startIndex && i.enabled);
    if (first < 0) throw new Error('There is no enabled clip to play from the start index on.');
    this.unsubscribe = this.link.subscribe((e) => this.onEvent(e), () => void this.resync());
    try {
      // With the clips' own tracks sent along, the group is only turned on, once, with all channels: a later `audio` command would end a transition.
      if (this.clipTracks) await this.link.setAudio?.(true)?.catch((err: unknown) => this.warn(`The audio was not turned on: ${err instanceof Error ? err.message : String(err)}`));
      const sent = this.sentFor(first, 0);
      const fadeInMs = this.transitions ? this.opts.fadeInMs : undefined;
      const videoFadeIn = this.videoTransitions ? this.opts.videoFadeIn : undefined;
      await this.link.cue({ ...sent.item, ...(fadeInMs ? { fadeInMs } : {}), ...(videoFadeIn?.durationMs ? { videoFadeIn } : {}) });
      await this.awaitFirstFrame(sent.item); // on a timeout it plays on, as before
      await this.applyAudio(sent);
      await this.link.play(sent.item.speed);
      this.playing = sent; // playing now; its item_started event may or may not come first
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

  /**
   * End the run and leave the player as it is: its cue, its cursor and whether it plays stay, and the entry playing goes on to its out
   * point and its end action. Only the queue behind it is cleared, so no later entry takes the player over. A new command of the
   * operator's that changes the picture in place (another angle) uses this instead of `stop`, which drops the cue and pauses.
   * Safe to call twice.
   */
  async release(): Promise<void> {
    if (!isActive(this.state)) return;
    this.state = 'stopped';
    this.cleanup();
    await this.link.clearQueue().catch(() => undefined);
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
      // An end action changed while paused goes with this play: it keeps the cue and the cursor, so the clip goes on from where it stood.
      const p = this.playing;
      const wanted = p ? this.endActionOf(p) : null;
      const change = p && wanted !== null && wanted !== p.item.end_action ? { endAction: wanted, clientRef: p.item.client_ref } : undefined;
      await this.link.play(p?.item.speed ?? 1, change);
      if (p && change) p.item.end_action = change.endAction;
      this.idlePolls = 0;
      this.state = 'running';
    });
    void this.fill();
  }

  /** With auto-play off: play the entry after the one held at its Out, or at the end apply the playlist's end action. Only while held. */
  async next(): Promise<void> {
    if (this.state !== 'held') throw new RunnerStateError(`Cannot go to the next entry: the playlist is ${this.state}, not held at an Out.`);
    await this.transition(async () => {
      // The saved list as it is now: an edit while held changes what plays.
      const target = this.playing ? this.after(this.playing) : null;
      if (!target) {
        if (this.endAction === 'live') await this.link.live();
        this.state = 'finished';
        this.cleanup();
        return;
      }
      await this.startEntry(target);
      this.state = 'running';
    }, true);
  }

  /**
   * Take the playlist as it is saved now. The entry playing goes on; what is queued behind it is cleared and rebuilt from the new
   * list. Resolves when Strom has the new queue. Throws RunnerStateError, changing nothing, if the entry playing is not in the list.
   * `change.endAction` is the playlist's end action as saved now (ADR-0016). The entry playing is never cued again: when it is the last
   * enabled one and its end changes, it gets a `play` with the new end action (see `retarget`); the others follow from `rebuild`.
   */
  update(items: RunnerItem[], change: { endAction?: EndAction; fadeOutMs?: number; videoFadeOut?: VideoFade } = {}): Promise<void> {
    const cur = this.playing;
    if (isActive(this.state) && cur && !items.some((i) => i.entryId === cur.entryId)) {
      throw new RunnerStateError('The entry that is playing cannot be removed from the playlist.');
    }
    this.items = items;
    if (change.fadeOutMs !== undefined) this.fadeOutMs = change.fadeOutMs;
    if (change.videoFadeOut !== undefined) this.videoFadeOut = change.videoFadeOut;
    const endChanged = change.endAction !== undefined && change.endAction !== this.endAction;
    if (change.endAction !== undefined) this.endAction = change.endAction;
    if (!isActive(this.state)) return Promise.resolve();
    this.changed();
    if (!endChanged) return this.rebuild();
    // Both are queued on the chain now, in this order: the playing entry's end first, then what is queued behind it.
    const retargeted = this.transition(() => this.retarget());
    const rebuilt = this.rebuild();
    return retargeted.then(() => rebuilt);
  }

  /**
   * The end action of the entry playing, after the playlist's changed. Strom's `play` with an `end_action` changes the cue's end without
   * moving it (a `cue` would park the player on `in`, and the clip would start again). Paused: nothing is sent, `resume` sends it.
   * The speed is the one Strom reports, as the fader may have changed it (ADR-0015).
   */
  private async retarget(): Promise<void> {
    const p = this.playing;
    if (this.state !== 'running' || !p) return;
    const wanted = this.endActionOf(p);
    if (wanted === null || wanted === p.item.end_action) return;
    const s = await this.link.state().catch(() => null);
    const speed = s?.speed && s.speed > 0 ? s.speed : p.item.speed;
    await this.link.play(speed, { endAction: wanted, clientRef: p.item.client_ref });
    p.item.end_action = wanted; // `finishAtEnd` reads it: it neither sends `live` twice nor misses it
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
    const ref = this.parse(s.currentRef);
    if (ref === null || s.cursor === null || s.cueIn === null || s.cueOut === null) return null;
    const ms = (from: string, to: string, speed: number) => Math.max(0, Number(BigInt(to) - BigInt(from)) / 1e6 / speed);
    const idx = this.items.findIndex((i) => i.entryId === ref.entryId);
    if (idx < 0) return null;
    const speed = this.playing && this.playing.entryId === ref.entryId && this.playing.pass === ref.pass ? this.playing.item.speed : this.items[idx]!.speed;
    const entryElapsed = ms(s.cueIn, s.cursor, speed);
    const entryRemaining = this.state === 'held' || this.state === 'finished' ? 0 : ms(s.cursor, s.cueOut, speed);
    // Enabled entries after this one, up to the last. The last one's out carries secondsAfter, and so does the cue of the entry playing when it is the last.
    let rest = 0;
    for (let i = idx + 1; i < this.items.length; i++) {
      const it = this.items[i]!;
      if (it.enabled) rest += ms(it.inT, this.outOf(i), it.speed);
    }
    return { entryElapsedMs: Math.round(entryElapsed), entryRemainingMs: Math.round(entryRemaining), playlistRemainingMs: Math.round(entryRemaining + rest) };
  }

  // ---- internals ----

  /** Run a change of state, after what is in flight, with the poll held off. A refusal by Strom is thrown; with `failRun` it also fails the run (a half-made change of entry cannot be told from a working one). */
  private transition(change: () => Promise<void>, failRun = false): Promise<void> {
    this.inflight++;
    const run = this.busy.then(async () => {
      this.moving = true;
      try {
        await change();
      } catch (err) {
        if (failRun) this.fail(err, true);
        throw err;
      } finally {
        this.moving = false;
        this.inflight--;
      }
      this.changed();
    });
    this.busy = run.catch(() => undefined);
    return run;
  }

  private hold(): void {
    if (this.state !== 'running') return;
    this.state = 'held';
    this.changed();
  }

  /** Wait for the cue's first frame. A wait that runs out is not an error here: the entry plays on (the behaviour of the old `settle`). */
  private async awaitFirstFrame(item: QueueItem): Promise<void> {
    if (this.link.awaitCue) await this.link.awaitCue(item);
    else await this.link.settle?.();
  }

  /** Cue an entry and play it now, replacing whatever was playing and queued. */
  private async startEntry(target: Sent): Promise<void> {
    await this.link.cue(target.item);
    await this.awaitFirstFrame(target.item); // on a timeout it plays on, as before
    await this.applyAudio(target);
    await this.link.play(target.item.speed);
    this.playing = target;
    this.queued = [];
    this.idlePolls = 0;
  }

  private lastEnabled(): number {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i]!.enabled) return i;
    return -1;
  }

  /** The out point of the entry at `idx`: the last enabled entry gets `secondsAfter`. */
  private outOf(idx: number): string {
    return idx === this.lastEnabled() ? later(this.items[idx]!.outT, this.secondsAfter) : this.items[idx]!.outT;
  }

  private ref(pass: number, entryId: string): string {
    return `${this.runId}${SEP}${pass}${SEP}${entryId}`;
  }

  /** What the cue of the entry at `idx` does at its end. Only the last item of a playlist that ends may do anything but hold: a runner that falls behind freezes, it never goes live by surprise. With auto-play off it is `next` that goes live, so Strom always holds. */
  private endActionAt(idx: number): EndAction {
    return this.autoPlay && idx === this.lastEnabled() && this.endAction === 'live' ? 'live' : 'freeze';
  }

  /** The end action the entry `s` should have now, or null when it is not in the list. */
  private endActionOf(s: { entryId: string }): EndAction | null {
    const idx = this.items.findIndex((i) => i.entryId === s.entryId);
    return idx < 0 ? null : this.endActionAt(idx);
  }

  private sentFor(idx: number, pass: number): Sent {
    const it = this.items[idx]!;
    const tracks = it.audio ? it.audioChannels : [];
    const ends = this.endAction !== 'loop' && idx === this.lastEnabled();
    const fadeOut = this.transitions && ends ? this.fadeOutMs : 0;
    const videoFadeOut = this.videoTransitions && ends && this.videoFadeOut?.durationMs ? this.videoFadeOut : undefined;
    return {
      entryId: it.entryId,
      pass,
      audio: it.audio,
      audioChannels: it.audioChannels,
      item: {
        source: it.source,
        in: it.inT,
        out: this.outOf(idx),
        speed: it.speed,
        end_action: this.endActionAt(idx),
        client_ref: this.ref(pass, it.entryId),
        ...(this.clipTracks && tracks ? { audio_tracks: tracks } : {}),
        ...(this.transitions && it.transition ? { transition: it.transition } : {}),
        ...(fadeOut ? { fadeOutMs: fadeOut } : {}),
        ...(this.videoTransitions && it.videoTransition ? { videoTransition: it.videoTransition } : {}),
        ...(videoFadeOut ? { videoFadeOut } : {}),
      },
    };
  }

  /**
   * The item that follows `from` in the list as it is now: the next enabled entry below it in the list, else (looping) the first
   * enabled entry of a new pass. Entries above `from` are passed for this pass. Null when nothing is left.
   */
  private after(from: { entryId: string; pass: number }): Sent | null {
    const at = this.items.findIndex((i) => i.entryId === from.entryId);
    if (at < 0) return null;
    for (let j = at + 1; j < this.items.length; j++) if (this.items[j]!.enabled) return this.sentFor(j, from.pass);
    if (this.endAction === 'loop') {
      const j = this.items.findIndex((i) => i.enabled);
      if (j >= 0) return this.sentFor(j, from.pass + 1);
    }
    return null;
  }

  /** What to add behind `base` (the queue, else the playing entry) to have `ahead` queued. */
  private extend(base: Sent[]): Sent[] {
    const out: Sent[] = [];
    let last: Sent | null = base.at(-1) ?? this.playing;
    while (last && base.length + out.length < this.ahead) {
      const nx = this.after(last);
      if (!nx) break;
      out.push(nx);
      last = nx;
    }
    return out;
  }

  private parse(ref: string | null): { pass: number; entryId: string } | null {
    if (!ref?.startsWith(`${this.runId}${SEP}`)) return null; // not ours: another run, or an operator's own cue
    const m = /^(\d+)-(.+)$/.exec(ref.slice(this.runId.length + 1));
    return m ? { pass: Number(m[1]), entryId: m[2]! } : null;
  }

  private same(a: { entryId: string; pass: number } | null, b: { entryId: string; pass: number } | null): boolean {
    return a !== null && b !== null && a.entryId === b.entryId && a.pass === b.pass;
  }

  /** Keep `ahead` items queued behind the one playing. Serialised, so two triggers cannot send the same item twice. */
  private fill(): Promise<void> {
    this.inflight++;
    const run = this.busy.then(async () => {
      try {
        while (this.autoPlay && this.state === 'running') {
          const [nx] = this.extend(this.queued);
          if (!nx || this.queued.length >= this.ahead) break;
          await this.link.queue(nx.item);
          this.queued.push(nx);
          this.changed();
        }
      } finally {
        this.inflight--;
      }
    });
    this.busy = run.catch(() => undefined);
    return run.catch((err) => this.fail(err));
  }

  /** Clear what Strom has queued and queue again from the current list. Serialised with `fill`. */
  /** The entries the rebuild in flight queues again. */
  private requeuing = new Set<string>();

  private rebuild(): Promise<void> {
    this.inflight++;
    const run = this.busy.then(async () => {
      try {
        if (!this.autoPlay || (this.state !== 'running' && this.state !== 'paused') || !this.playing) return; // held: nothing is queued; `next` reads the list
        // An item may have started since the last event: start from what is playing, not from what was.
        const s = await this.link.state().catch(() => null);
        const ref = s ? this.parse(s.currentRef) : null;
        if (ref) this.started(ref, false);
        const want = this.extend([]);
        if (JSON.stringify(want.map((w) => w.item)) === JSON.stringify(this.queued.map((q) => q.item))) return; // nothing queued changes
        this.requeuing = new Set(want.map((w) => w.entryId));
        // With transitions the first clip replaces the queue in one command: Strom then keeps a transition that is running into the same clip,
        // so a change applies from the next one that has not started. Removing the queued clip would end it.
        const replace = (this.transitions || this.videoTransitions) && want.length > 0;
        if (!replace) await this.link.clearQueue(); // the entry playing goes on to its out point
        this.queued = [];
        for (const [i, w] of want.entries()) {
          await this.link.queue(w.item, replace && i === 0 ? { replace: true } : undefined);
          this.queued.push(w);
        }
        this.changed();
      } finally {
        this.requeuing = new Set();
        this.inflight--;
      }
    });
    this.busy = run.catch(() => undefined);
    return run.catch((err) => this.fail(err, true));
  }

  private onEvent(e: LinkEvent): void {
    // Back to live while paused or held does not end the run, but the group is on all channels again.
    if (e.type === 'live' && (this.state === 'paused' || this.state === 'held') && !this.moving) this.resetAudio();
    if (this.state !== 'running' || this.moving) return;
    // The player went live by someone else's command (the operator's Back to live): that ends the run, and Strom drops the queue with
    // it, so the items it was about to switch to are not failures. Our own `live` is only sent when the run is not running.
    if (e.type === 'live') {
      this.state = 'stopped';
      this.cleanup();
      this.changed();
      return;
    }
    const ref = this.parse(e.clientRef);
    if (ref === null) return;
    if (e.type === 'source_failed') {
      // Strom prepares a queued clip on another camera early and drops that lane when the queue is cleared: that is our own rebuild, not a
      // failure. So is a failure reported for an entry a rebuild in flight queues again.
      if (e.error === 'its clip left the queue' || e.error === 'replaced by a later switch' || this.requeuing.has(ref.entryId)) {
        this.opts.debug?.(`ignored source_failed for ${e.clientRef}: ${e.error ?? 'rebuild in flight'}`);
        return;
      }
      const it = this.items.find((i) => i.entryId === ref.entryId);
      this.fail(new Error(`Strom could not switch to the source of entry ${this.items.indexOf(it!) + 1} (${it?.name ?? ref.entryId}).`));
    } else if (e.type === 'item_started') {
      this.started(ref);
    } else if (e.type === 'ended' && this.same(ref, this.playing)) {
      if (!this.autoPlay) this.hold();
      else if (this.queued.length === 0 && this.inflight === 0 && this.after(this.playing!) === null) this.finishAtEnd();
    }
  }

  private warn(message: string): void {
    try { (this.opts.warn ?? this.opts.debug)?.(message); } catch { /* logging must not stop the playlist */ }
  }

  /**
   * Tell the player the audio of the entry `s` as it starts. Best effort: a Strom that does not know the command yet must not stop the playlist.
   * The `audio` command of a queued entry would change the audio of the one still playing, so it is sent as the entry starts. The list as
   * it is now wins over the audio the entry had when it was queued, so an edit of a queued entry's audio is heard.
   * Not on a Strom that takes a clip's own tracks: they went with its `cue` or `cue_next`.
   */
  private async applyAudio(s: Sent): Promise<void> {
    if (this.clipTracks) return;
    const key = `${s.pass}${SEP}${s.entryId}`;
    if (key === this.audioOf) return; // an entry's start can be seen twice: by its event and by the state
    this.audioOf = key;
    const now = this.items.find((i) => i.entryId === s.entryId);
    const audio = now?.audio ?? s.audio;
    const channels = now ? now.audioChannels : s.audioChannels;
    this.partialAudio = !audio || (channels !== undefined && !now?.allChannels);
    try {
      const sent = await this.link.setAudio?.(audio, channels);
      if (sent === 'on-off') this.warn(`Strom does not take audio channels: entry ${s.entryId} sent as audio ${audio ? 'on' : 'off'} only (the first track plays when on).`);
    } catch (err) {
      this.warn(`The audio of entry ${s.entryId} was not set: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Give the group back all its channels (ADR-0022 decision 4: a camera on preview or program with no clip plays all of them). Strom's `audio`
   * without `audio_tracks` means all tracks and undoes an earlier choice (strom docs/REPLAY_API.md:128 @ 39561f7). Sent only when this run left
   * a selection that was not all channels. Best effort like `applyAudio`: a refusal is logged and never fails the run.
   */
  private resetAudio(): void {
    if (!this.partialAudio) return;
    this.partialAudio = false;
    const sent = this.link.setAudio?.(true);
    if (sent) sent.catch((err) => this.warn(`The audio was not reset to all channels: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** `ref` started: it is the entry playing now, and what was queued before it is behind us. */
  private started(ref: { entryId: string; pass: number }, refill = true): void {
    if (this.same(ref, this.playing)) return;
    const k = this.queued.findIndex((q) => this.same(q, ref));
    if (k < 0) return;
    this.playing = this.queued[k]!;
    this.queued.splice(0, k + 1);
    void this.applyAudio(this.playing);
    this.changed();
    if (refill) void this.fill();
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
    const ref = this.parse(s.currentRef);
    const onPlaying = s.currentRef === null || this.same(ref, this.playing);
    if (!this.autoPlay) {
      // One entry at a time: a player that is not moving while its entry is still the current one has reached its Out and the event was missed.
      const idle = (s.speed === 0 || s.speed === null) && onPlaying;
      this.idlePolls = idle ? this.idlePolls + 1 : 0;
      if (this.idlePolls >= 2) {
        this.idlePolls = 0;
        this.hold();
      }
      return;
    }
    const settled = this.queued.length === 0 && this.inflight === 0; // before this poll starts a fill of its own
    if (ref) this.started(ref);
    else void this.fill();
    // Nothing queued by us, and the player not moving, twice in a row: the playing entry ended and the event was missed. With nothing after it
    // the run is over; with something after it (an edit landed as it ended) the next entry is started here.
    const idle = s.queued === 0 && (s.speed === 0 || s.speed === null) && onPlaying;
    this.idlePolls = idle && settled ? this.idlePolls + 1 : 0;
    if (this.idlePolls >= 2) {
      this.idlePolls = 0;
      const target = this.playing ? this.after(this.playing) : null;
      if (target === null) this.finishAtEnd();
      else void this.transition(() => this.startEntry(target), true).catch(() => undefined);
    }
  }

  /** The last entry ended with nothing after it. The playing entry may have been cued before it became the last, so a `live` end action is made good here. */
  private finishAtEnd(): void {
    if (this.state !== 'running') return;
    if (this.endAction === 'live' && this.autoPlay && this.playing?.item.end_action !== 'live') void this.link.live().catch(() => undefined);
    this.finish();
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
    this.resetAudio(); // every end of a run comes through here: stop, release, finished, failed, the live end action
  }

  private changed(): void {
    this.opts.onChange?.(this.status());
  }
}
