import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

// The stall log (#343): when the event loop could not run for a while, one warning after the fact says for how long, how much
// CPU the process used in that time and whether the container's CPU limit held it back.

/** cgroup v2 first, then the two usual places of cgroup v1. */
const CPU_STAT_PATHS = ['/sys/fs/cgroup/cpu.stat', '/sys/fs/cgroup/cpu,cpuacct/cpu.stat', '/sys/fs/cgroup/cpu/cpu.stat'];

export interface Throttle {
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
}

/** The throttle counters in the text of a `cpu.stat`, or undefined when it has none. */
export function parseCpuStat(text: string): Throttle | undefined {
  const fields = new Map(text.split('\n').map((line) => {
    const [name, value] = line.split(' ');
    return [name, Number(value)] as const;
  }));
  const periods = fields.get('nr_throttled');
  const usec = fields.get('throttled_usec');
  const nsec = fields.get('throttled_time');
  const ms = usec !== undefined ? usec / 1e3 : nsec !== undefined ? nsec / 1e6 : undefined;
  if (periods === undefined || ms === undefined || !Number.isFinite(periods) || !Number.isFinite(ms)) return undefined;
  return { periods, ms };
}

async function readThrottle(paths: string[]): Promise<Throttle | undefined> {
  for (const path of paths) {
    try {
      const throttle = parseCpuStat(await readFile(path, 'utf8'));
      if (throttle) return throttle;
    } catch {
      // Not there (not Linux, no cgroup, the other cgroup version): try the next one.
    }
  }
  return undefined;
}

/** Starts watching the event loop. The timer does not keep the process alive. Returns the function that stops it. */
export function startStallWatch(log: { warn(fields: object, message: string): void }, options: StallWatchOptions = {}): () => void {
  const { intervalMs = 100, thresholdMs = 500, now = () => performance.now(), cpuStatPaths = CPU_STAT_PATHS } = options;

  let lastTick = now();
  let lastCpu = process.cpuUsage();
  let lastThrottle: Throttle | undefined;
  const sample = () => readThrottle(cpuStatPaths).then((throttle) => (lastThrottle = throttle));
  void sample();

  const timer = setInterval(() => {
    const tick = now();
    const cpu = process.cpuUsage();
    const stalledMs = tick - lastTick - intervalMs;
    const cpuUserMs = Math.round((cpu.user - lastCpu.user) / 1000);
    const cpuSystemMs = Math.round((cpu.system - lastCpu.system) / 1000);
    lastTick = tick;
    lastCpu = cpu;
    // Taken before the new read below, so it is the snapshot from before the stall.
    const before = lastThrottle;
    const read = sample();
    if (stalledMs <= thresholdMs) return;
    void read.then((after) => {
      const throttle = before && after
        ? { throttledPeriods: after.periods - before.periods, throttledMs: Math.round(after.ms - before.ms) }
        : { throttle: 'unavailable' };
      log.warn({ stalledMs: Math.round(stalledMs), cpuUserMs, cpuSystemMs, ...throttle }, 'the server stalled: its event loop could not run');
    });
  }, intervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
