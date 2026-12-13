import type { DocumentScope } from 'nano';
import { gpuHourId, isConflict, isNotFound, type Db, type GpuHourDoc } from '../db/index.js';
import { listFlows, type StromFlow } from '../routes/playback.js';
import { isCameraBlock, isPrvGroup, replayGroupOf } from './replay-flow.js';
import type { StromClient } from './strom.js';

/** How often the meter looks at Strom's flow list. A constant, not a setting: a flow that vanishes is settled no later than its last sighting, so this bounds only how late a start is noticed. */
export const METER_INTERVAL_MS = 15_000;

const HOUR_MS = 3_600_000;
/** The look at each top of the hour comes this long after it, so the hour has ended by the meter's clock. */
const BOUNDARY_LOOK_DELAY_MS = 1000;
const SECOND_MS = 1000;
/** The one document the meter keeps its own state in. */
const STATE_ID = 'gpu-meter-state';
/** Tries at one bucket when another writer changes it between the read and the write. */
const WRITE_TRIES = 5;

/** What the meter keeps for a replay it counts: the flow, and the instant it has counted up to (whole seconds). */
interface Run {
  flowId: string;
  countedUntil: number;
  /** A stop was requested at this instant but its last seconds could not be written yet; the next look settles them. */
  endAt?: number;
}

/** The meter's persisted state, so a restart of this service neither loses nor repeats time. */
export interface GpuMeterStateDoc {
  _id: string;
  _rev?: string;
  type: 'gpu-meter-state';
  /** When metering was first enabled here (ISO). Nothing before it is ever counted. Written once. */
  enabledAt: string;
  /** The replays counted now: set id -> flow and the instant counted up to (ISO). */
  running: Record<string, { flowId: string; countedUntil: string }>;
}

export interface GpuMeterOptions {
  db: Db;
  strom: StromClient;
  settings: { gpuPool: string; gpuClass: string };
  /** The clock, in ms. Tests inject theirs. */
  now?: () => number;
  intervalMs?: number;
  log?: (message: string) => void;
}

const hourStart = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS;
const wholeSecond = (ms: number) => Math.floor(ms / SECOND_MS) * SECOND_MS;

/**
 * The replay sets whose flow is playing, set id -> flow id. The logic of `GET /playback/running` (a camera block whose group is
 * `studio-<id>`, not the `-prv` group, so an older two-flow replay is one set) and the test the start waits on (`playing`).
 * When two playing flows claim one set (a replacement in progress), `prefer` names the flow the meter already counts.
 */
export function playingSets(flows: readonly StromFlow[], prefer: ReadonlyMap<string, string> = new Map()): Map<string, string> {
  const prefix = replayGroupOf('');
  const out = new Map<string, string>();
  for (const f of flows) {
    if (!/^playing$/i.test(f.gst_state ?? '')) continue;
    for (const b of f.blocks ?? []) {
      const g = b.properties?.['group'] ?? b.properties?.['replay_group'];
      if (!isCameraBlock(b.id) || typeof g !== 'string' || !g.startsWith(prefix) || isPrvGroup(g)) continue;
      const set = g.slice(prefix.length);
      if (!out.has(set) || prefer.get(set) === f.id) out.set(set, f.id);
    }
  }
  return out;
}

/**
 * GPU time per replay set (osc-gpu-usage/v1): the wall-clock time the set's one replay flow is playing, written as `gpu-hour`
 * buckets, whole seconds per UTC hour. Every playing replay flow counts, whatever encoder Strom picked.
 *
 * It counts from the moment it sees a flow playing (a start, or a look at Strom's flow list), keeps the instant it has counted up
 * to for each replay in CouchDB, and adds the seconds to the current hour's bucket every look. A flow that is gone stays counted up
 * to its last sighting. The explicit stop paths settle their final seconds at the moment of the stop. All work runs one at a time.
 * Times are whole seconds, rounded down: the meter never counts a second it did not see.
 */
export class GpuMeter {
  private readonly runs = new Map<string, Run>();
  private readonly clock: () => number;
  private readonly intervalMs: number;
  private enabledAt = 0;
  private boundaryTimer: NodeJS.Timeout | undefined;
  private rev: string | undefined;
  private loaded = false;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: GpuMeterOptions) {
    this.clock = opts.now ?? Date.now;
    this.intervalMs = opts.intervalMs ?? METER_INTERVAL_MS;
  }

  private get docs() {
    return this.opts.db.docs as unknown as DocumentScope<GpuHourDoc | GpuMeterStateDoc>;
  }
  private log(message: string) {
    try {
      this.opts.log?.(message);
    } catch {
      // A failing logger must not turn the meter's promises into rejections: callers do not await them.
    }
  }

  /** The meter's clock, so a stop path can take the instant before it acts. */
  now(): number {
    return this.clock();
  }

  /** Looks once now, then every interval and a moment after each top of the hour. The timers do not keep the process alive. */
  async start(): Promise<void> {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
    this.scheduleBoundaryLook();
    await this.tick();
  }

  /** A look just after the next top of the hour (by the meter's clock), so the hour that closed is settled moments after it closes. */
  private scheduleBoundaryLook(): void {
    const now = this.clock();
    const delay = hourStart(now) + HOUR_MS - now + BOUNDARY_LOOK_DELAY_MS;
    this.boundaryTimer = setTimeout(() => {
      void this.tick();
      if (this.timer) this.scheduleBoundaryLook();
    }, delay);
    this.boundaryTimer.unref();
  }

  /** Resolves when the work queued so far is done. Never rejects. */
  idle(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  /** Stops the timers and waits for the work in hand. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.boundaryTimer) clearTimeout(this.boundaryTimer);
    this.timer = undefined;
    this.boundaryTimer = undefined;
    await this.queue;
  }

  /** The replays counted now, in seconds counted since the last write, for the current hour: what `/metrics` adds to the stored buckets. */
  liveSeconds(): Map<string, number> {
    const now = wholeSecond(this.clock());
    const out = new Map<string, number>();
    for (const [set, run] of this.runs) {
      if (run.endAt !== undefined) continue;
      const seconds = Math.floor((now - Math.max(run.countedUntil, hourStart(now))) / SECOND_MS);
      if (seconds > 0) out.set(set, seconds);
    }
    return out;
  }

  /** How many replays are counted now. */
  active(): number {
    return [...this.runs.values()].filter((r) => r.endAt === undefined).length;
  }

  /** Looks at Strom's flow list: counts what plays, settles what stopped or vanished. Never throws. */
  tick(): Promise<void> {
    return this.enqueue(async () => {
      if (!(await this.load())) return;
      const at = wholeSecond(this.clock());
      let flows: StromFlow[];
      try {
        flows = await listFlows(this.opts.strom);
      } catch (err) {
        this.log(`gpu meter: Strom could not be read, nothing settled (${err instanceof Error ? err.message : String(err)})`);
        return;
      }
      const playing = playingSets(flows, new Map([...this.runs].map(([set, r]) => [set, r.flowId])));
      let ok = true;
      for (const [set, run] of [...this.runs]) {
        try {
          if (run.endAt !== undefined) await this.accrue(set, run, run.endAt);
          else if (playing.get(set) === run.flowId) {
            await this.accrue(set, run, at);
            continue;
          }
          // Stopped (its last seconds are written) or gone: the replay was counted up to its last sighting, which is where it ends.
          this.runs.delete(set);
        } catch (err) {
          ok = false;
          this.log(`gpu meter: could not write the usage of ${set} (${err instanceof Error ? err.message : String(err)})`);
        }
      }
      // A replay seen playing for the first time counts from now: nothing before it was seen.
      for (const [set, flowId] of playing) if (!this.runs.has(set)) this.runs.set(set, { flowId, countedUntil: Math.max(at, this.enabledAt) });
      if (ok) await this.save();
    });
  }

  /** The start path saw `flowId` playing: counts it from `at`. A replay already counted under another flow is settled at `at` first. Never throws. */
  started(set: string, flowId: string, at: number = this.clock()): Promise<void> {
    return this.enqueue(async () => {
      if (!(await this.load())) return;
      const run = this.runs.get(set);
      if (run && run.flowId === flowId && run.endAt === undefined) return;
      if (run) {
        try {
          await this.accrue(set, run, run.endAt ?? wholeSecond(at));
        } catch (err) {
          this.log(`gpu meter: could not settle the previous flow of ${set} (${err instanceof Error ? err.message : String(err)})`);
        }
      }
      this.runs.set(set, { flowId, countedUntil: Math.max(wholeSecond(at), this.enabledAt) });
      await this.save();
    });
  }

  /** The replay of `set` was stopped at `at`: writes its final seconds. A set not counted is left alone. Never throws. */
  stopped(set: string, at: number = this.clock()): Promise<void> {
    return this.enqueue(async () => {
      if (!(await this.load())) return;
      const run = this.runs.get(set);
      if (!run) return;
      try {
        await this.accrue(set, run, wholeSecond(at));
        this.runs.delete(set);
      } catch (err) {
        // Kept with its end: the next look writes the rest.
        run.endAt = wholeSecond(at);
        this.log(`gpu meter: could not write the final usage of ${set}, it will be retried (${err instanceof Error ? err.message : String(err)})`);
      }
      await this.save();
    });
  }

  /** One at a time, in order; a failure never breaks the chain. */
  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.queue.then(work).catch((err) => this.log(`gpu meter: ${err instanceof Error ? err.message : String(err)}`));
    this.queue = next;
    return next;
  }

  /** Reads the persisted state once (creating it with the enablement time the first time). False when the store cannot be read: nothing is counted then. */
  private async load(): Promise<boolean> {
    if (this.loaded) return true;
    try {
      let doc: GpuMeterStateDoc | undefined;
      try {
        doc = (await this.docs.get(STATE_ID)) as GpuMeterStateDoc;
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
      const now = wholeSecond(this.clock());
      if (!doc) {
        doc = { _id: STATE_ID, type: 'gpu-meter-state', enabledAt: new Date(now).toISOString(), running: {} };
        this.rev = (await this.docs.insert(doc)).rev;
      } else this.rev = doc._rev;
      const enabledAt = Date.parse(doc.enabledAt);
      this.enabledAt = Number.isFinite(enabledAt) ? enabledAt : now;
      for (const [set, r] of Object.entries(doc.running ?? {})) {
        const t = Date.parse(r.countedUntil);
        // Never before the enablement: time from before metering was on is not counted.
        if (typeof r.flowId === 'string' && Number.isFinite(t)) this.runs.set(set, { flowId: r.flowId, countedUntil: Math.max(wholeSecond(t), this.enabledAt) });
      }
      this.loaded = true;
      return true;
    } catch (err) {
      this.log(`gpu meter: the state could not be read, nothing is counted (${err instanceof Error ? err.message : String(err)})`);
      return false;
    }
  }

  /** Writes the state. False when it could not be written. */
  private async save(): Promise<boolean> {
    const running: GpuMeterStateDoc['running'] = {};
    for (const [set, r] of this.runs) running[set] = { flowId: r.flowId, countedUntil: new Date(r.countedUntil).toISOString() };
    const doc: GpuMeterStateDoc = {
      _id: STATE_ID,
      type: 'gpu-meter-state',
      enabledAt: new Date(this.enabledAt).toISOString(),
      running,
      ...(this.rev ? { _rev: this.rev } : {}),
    };
    try {
      this.rev = (await this.docs.insert(doc)).rev;
      return true;
    } catch (err) {
      this.log(`gpu meter: the state could not be written (${err instanceof Error ? err.message : String(err)})`);
      // Someone else wrote it (a second instance, which is not supported): take its revision so the next write is not refused for ever.
      if (isConflict(err)) this.rev = ((await this.docs.get(STATE_ID).catch(() => undefined)) as GpuMeterStateDoc | undefined)?._rev ?? this.rev;
      return false;
    }
  }

  /** Adds the seconds of `[run.countedUntil, to)` to the hour buckets they fall in, and moves `countedUntil` as each is written. */
  private async accrue(set: string, run: Run, to: number): Promise<void> {
    while (run.countedUntil < to) {
      const hour = hourStart(run.countedUntil);
      const end = Math.min(to, hour + HOUR_MS);
      await this.addSeconds(hour, set, (end - run.countedUntil) / SECOND_MS);
      run.countedUntil = end;
    }
  }

  private async addSeconds(hourMs: number, resource: string, seconds: number): Promise<void> {
    const hour = new Date(hourMs).toISOString();
    const id = gpuHourId(hour, resource);
    for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
      let cur: GpuHourDoc | undefined;
      try {
        cur = (await this.docs.get(id)) as GpuHourDoc;
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
      const doc: GpuHourDoc = cur
        ? { ...cur, seconds: Math.min(3600, cur.seconds + seconds) }
        : { _id: id, type: 'gpu-hour', hour, resource, gpuPool: this.opts.settings.gpuPool, gpuClass: this.opts.settings.gpuClass, seconds: Math.min(3600, seconds) };
      try {
        await this.docs.insert(doc);
        return;
      } catch (err) {
        if (!isConflict(err)) throw err;
      }
    }
    throw new Error(`the bucket ${id} kept changing`);
  }
}

/** The meter for this service, or `undefined` when metering is off (no `GPU_POOL`) or there is no Strom to look at. Off: nothing is written and Strom is not polled for it. */
export function createGpuMeter(config: { gpuPool?: string; gpuClass?: string }, db: Db, strom: StromClient | undefined, log?: (message: string) => void): GpuMeter | undefined {
  if (!config.gpuPool || !strom) return undefined;
  return new GpuMeter({ db, strom, settings: { gpuPool: config.gpuPool, gpuClass: config.gpuClass ?? 'shared' }, log });
}
