import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

// The stall log (#343): when the event loop could not run for a while, one warning after the fact says for how long, how much
// CPU the process used in that time, whether the container's CPU limit held it back, how long the main thread waited for a CPU
// and how many major page faults there were. The counters are small in-memory kernel files, read synchronously at every tick:
// an asynchronous read would need more turns of the very loop that is stalling.

/** cgroup v2 first, then the two usual places of cgroup v1. */
const CPU_STAT_PATHS = ['/sys/fs/cgroup/cpu.stat', '/sys/fs/cgroup/cpu,cpuacct/cpu.stat', '/sys/fs/cgroup/cpu/cpu.stat'];

export interface Throttle {
  /** `nr_periods`: how many periods of the CPU quota have passed. It only rises in a cgroup that has a quota. */
  elapsed: number;
  /** `nr_throttled`: how many periods the cgroup was throttled in. */
  periods: number;
  /** `throttled_usec` (v2) or `throttled_time`, in ns (v1), in ms. */
  ms: number;
}

export interface StallWatchOptions {
  intervalMs?: number;
  thresholdMs?: number;
  /** Milliseconds on a monotonic clock. */
  now?: () => number;
  cpuStatPaths?: string[];
  cgroupPath?: string;
  schedstatPath?: string;
  statPath?: string;
}

/** The CPU quota counters in the text of a `cpu.stat`, or undefined when it has none. */
export function parseCpuStat(text: string): Throttle | undefined {
  const fields = new Map(text.split('\n').map((line) => {
    const [name, value] = line.split(' ');
    return [name, Number(value)] as const;
  }));
  const elapsed = fields.get('nr_periods');
  const periods = fields.get('nr_throttled');
  const usec = fields.get('throttled_usec');
  const nsec = fields.get('throttled_time');
  const ms = usec !== undefined ? usec / 1e3 : nsec !== undefined ? nsec / 1e6 : undefined;
  if (elapsed === undefined || periods === undefined || ms === undefined) return undefined;
  if (!Number.isFinite(elapsed) || !Number.isFinite(periods) || !Number.isFinite(ms)) return undefined;
  return { elapsed, periods, ms };
}

const count = (value: string | undefined) => (value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined);

/** The second field of a `schedstat`, the time spent waiting on a runqueue (in ns), in ms. */
function parseRunQueueMs(text: string): number | undefined {
  const ns = count(text.trim().split(/\s+/)[1]);
  return ns === undefined ? undefined : ns / 1e6;
}

/** `majflt`, field 12 of a `stat`. Counted from the last `)`: the command name before it can hold spaces and parentheses. */
function parseMajorFaults(text: string): number | undefined {
  const end = text.lastIndexOf(')');
  // What follows starts at field 3.
  return end < 0 ? undefined : count(text.slice(end + 1).trim().split(/\s+/)[12 - 3]);
}

/** The text of a file, or undefined when it cannot be read (not Linux, no cgroup, the other cgroup version). */
function read(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function parseFile<T>(path: string, parse: (text: string) => T | undefined): T | undefined {
  const text = read(path);
  return text === undefined ? undefined : parse(text);
}

/** The CPU limit of the cgroup whose `cpu.stat` this is: `cpu.max` (v2) or the two `cfs` files (v1), as they read. */
function cpuLimit(cpuStatPath: string): string {
  const file = (name: string) => read(join(dirname(cpuStatPath), name))?.trim();
  const max = file('cpu.max');
  if (max !== undefined) return max;
  const quota = file('cpu.cfs_quota_us');
  const period = file('cpu.cfs_period_us');
  return quota !== undefined && period !== undefined ? `cfs_quota_us=${quota} cfs_period_us=${period}` : 'unavailable';
}

interface Log {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

/** Starts watching the event loop. The timer does not keep the process alive. Returns the function that stops it. */
export function startStallWatch(log: Log, options: StallWatchOptions = {}): () => void {
  const {
    intervalMs = 100,
    thresholdMs = 500,
    now = () => performance.now(),
    cpuStatPaths = CPU_STAT_PATHS,
    cgroupPath = '/proc/self/cgroup',
    schedstatPath = '/proc/self/schedstat',
    statPath = '/proc/self/stat',
  } = options;

  const cpuStatPath = cpuStatPaths.find((path) => parseFile(path, parseCpuStat) !== undefined);
  log.info(
    {
      cgroup: read(cgroupPath)?.trim() ?? 'unavailable',
      cpuStatPath: cpuStatPath ?? 'unavailable',
      cpuLimit: cpuStatPath === undefined ? 'unavailable' : cpuLimit(cpuStatPath),
    },
    'watching for stalls of the event loop',
  );

  const sample = () => ({
    time: now(),
    cpu: process.cpuUsage(),
    throttle: cpuStatPath === undefined ? undefined : parseFile(cpuStatPath, parseCpuStat),
    runQueueMs: parseFile(schedstatPath, parseRunQueueMs),
    majorFaults: parseFile(statPath, parseMajorFaults),
  });
  let last = sample();

  const timer = setInterval(() => {
    const before = last;
    const after = (last = sample());
    const stalledMs = after.time - before.time - intervalMs;
    if (stalledMs <= thresholdMs) return;
    const throttle = before.throttle && after.throttle
      ? {
          cpuPeriods: after.throttle.elapsed - before.throttle.elapsed,
          throttledPeriods: after.throttle.periods - before.throttle.periods,
          throttledMs: Math.round(after.throttle.ms - before.throttle.ms),
        }
      : { throttle: 'unavailable' };
    log.warn(
      {
        stalledMs: Math.round(stalledMs),
        cpuUserMs: Math.round((after.cpu.user - before.cpu.user) / 1000),
        cpuSystemMs: Math.round((after.cpu.system - before.cpu.system) / 1000),
        ...throttle,
        runQueueMs: before.runQueueMs === undefined || after.runQueueMs === undefined ? 'unavailable' : Math.round(after.runQueueMs - before.runQueueMs),
        majorFaults: before.majorFaults === undefined || after.majorFaults === undefined ? 'unavailable' : after.majorFaults - before.majorFaults,
      },
      'the server stalled: its event loop could not run',
    );
  }, intervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
