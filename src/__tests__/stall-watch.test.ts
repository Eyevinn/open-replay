import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCpuStat, startStallWatch, type StallWatchOptions } from '../lib/stall-watch.js';

const v2 = (periods: number, usec: number, elapsed = 500) => `usage_usec 9000000\nuser_usec 6000000\nsystem_usec 3000000\nnr_periods ${elapsed}\nnr_throttled ${periods}\nthrottled_usec ${usec}\n`;
const v1 = (periods: number, nsec: number) => `nr_periods 500\nnr_throttled ${periods}\nthrottled_time ${nsec}\n`;
const schedstat = (waitNs: number) => `123456789 ${waitNs} 42\n`;
// The command name holds spaces and parentheses; majflt is field 12.
const procStat = (majflt: number) => `7 (node (a) b) S 1 7 7 0 -1 4194304 9000 0 ${majflt} 0 50 20 0 0 20 0 11 0 100\n`;

function block(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end);
}

describe('parseCpuStat', () => {
  it('reads cgroup v2, with throttled_usec', () => {
    expect(parseCpuStat(v2(12, 3_400_000))).toEqual({ elapsed: 500, periods: 12, ms: 3400 });
  });

  it('reads cgroup v1, with throttled_time in ns', () => {
    expect(parseCpuStat(v1(7, 2_500_000_000))).toEqual({ elapsed: 500, periods: 7, ms: 2500 });
  });

  it('finds nothing in a cpu.stat without throttle counters', () => {
    expect(parseCpuStat('usage_usec 9000000\nuser_usec 6000000\n')).toBeUndefined();
  });
});

describe('stall watch', () => {
  let dir: string;
  let stop: (() => void) | undefined;
  let lines: Array<Record<string, unknown>>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'stall-watch-'));
    lines = [];
  });

  afterEach(() => {
    stop?.();
    rmSync(dir, { recursive: true, force: true });
  });

  const file = (name: string) => join(dir, name);

  /** A watcher on a real pino logger, reading only fixture files. `lines` gets the warnings, `started` the info lines. */
  let started: Array<Record<string, unknown>>;
  function start(options: StallWatchOptions = {}) {
    started = [];
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        const line = JSON.parse(String(chunk)) as Record<string, unknown>;
        (line['level'] === 30 ? started : lines).push(line);
        cb();
      },
    });
    const app = Fastify({ logger: { level: 'info', stream: logStream } });
    stop = startStallWatch(app.log, {
      cpuStatPaths: [file('not-there'), file('cpu.stat')],
      cgroupPath: file('cgroup'),
      schedstatPath: file('schedstat'),
      statPath: file('stat'),
      ...options,
    });
  }

  /** Starts it and lets it tick. */
  async function watch(options: StallWatchOptions = {}) {
    start(options);
    await sleep(250);
  }

  function counters(elapsed: number, periods: number, usec: number, waitNs: number, majflt: number) {
    writeFileSync(file('cpu.stat'), v2(periods, usec, elapsed));
    writeFileSync(file('schedstat'), schedstat(waitNs));
    writeFileSync(file('stat'), procStat(majflt));
  }

  it('writes one warning for a long block, with the change of every counter over it', async () => {
    counters(500, 2, 1_000_000, 5_000_000, 10);
    await watch();
    counters(507, 5, 1_300_000, 655_000_000, 14);
    block(700);
    await sleep(300);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 40, cpuPeriods: 7, throttledPeriods: 3, throttledMs: 300, runQueueMs: 650, majorFaults: 4 });
    expect(lines[0]!['stalledMs']).toBeGreaterThan(500);
    expect((lines[0]!['cpuUserMs'] as number) + (lines[0]!['cpuSystemMs'] as number)).toBeGreaterThan(0);
  });

  it('writes the warning in the tick that finds the stall, covering only the time since the tick before', () => {
    vi.useFakeTimers();
    try {
      let time = 0;
      counters(500, 2, 1_000_000, 5_000_000, 10);
      start({ now: () => time });
      counters(501, 2, 1_000_000, 6_000_000, 11);
      time += 100;
      vi.advanceTimersByTime(100);
      counters(503, 2, 1_000_000, 9_000_000, 13);
      time += 1100;
      vi.advanceTimersByTime(100);

      // Nothing has been awaited.
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ stalledMs: 1000, cpuPeriods: 2, runQueueMs: 3, majorFaults: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes nothing for a short block', async () => {
    counters(500, 2, 1_000_000, 5_000_000, 10);
    await watch();
    block(100);
    await sleep(300);
    expect(lines).toEqual([]);
  });

  it.each([
    ['missing', undefined],
    ['malformed', 'garbage\n'],
    ['cut short', '7 (node) S 1\n'],
  ])('says "unavailable" when schedstat and stat are %s', async (_name, text) => {
    writeFileSync(file('cpu.stat'), v2(2, 1_000_000));
    if (text !== undefined) {
      writeFileSync(file('schedstat'), text);
      writeFileSync(file('stat'), text);
    }
    await watch();
    block(700);
    await sleep(300);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ cpuPeriods: 0, runQueueMs: 'unavailable', majorFaults: 'unavailable' });
  });

  it('leaves the throttle fields out and says so when cpu.stat cannot be read', async () => {
    await watch();
    block(700);
    await sleep(300);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ throttle: 'unavailable' });
    expect(lines[0]).not.toHaveProperty('cpuPeriods');
    expect(lines[0]).not.toHaveProperty('throttledPeriods');
    expect(lines[0]).not.toHaveProperty('throttledMs');
    expect(lines[0]!['stalledMs']).toBeGreaterThan(500);
  });

  it('writes one line at the start with the cgroup, the cpu.stat it reads and that group\'s limit', async () => {
    writeFileSync(file('cgroup'), '0::/some/group\n');
    writeFileSync(file('cpu.max'), '200000 100000\n');
    writeFileSync(file('cpu.stat'), v2(2, 1_000_000));
    await watch();

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ cgroup: '0::/some/group', cpuStatPath: file('cpu.stat'), cpuLimit: '200000 100000' });
  });

  it('gives the limit of cgroup v1 from the cfs files', () => {
    writeFileSync(file('cpu.stat'), v1(1, 0));
    writeFileSync(file('cpu.cfs_quota_us'), '-1\n');
    writeFileSync(file('cpu.cfs_period_us'), '100000\n');
    start();

    expect(started[0]).toMatchObject({ cpuLimit: 'cfs_quota_us=-1 cfs_period_us=100000' });
  });

  it('says "unavailable" at the start for a limit that is not there', () => {
    writeFileSync(file('cpu.stat'), v2(2, 1_000_000));
    start();

    expect(started[0]).toMatchObject({ cgroup: 'unavailable', cpuStatPath: file('cpu.stat'), cpuLimit: 'unavailable' });
  });

  it('says "unavailable" at the start when there is no cpu.stat', () => {
    start();

    expect(started[0]).toMatchObject({ cpuStatPath: 'unavailable', cpuLimit: 'unavailable' });
  });
});
