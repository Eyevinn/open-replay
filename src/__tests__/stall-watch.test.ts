import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseCpuStat, startStallWatch } from '../lib/stall-watch.js';

const v2 = (periods: number, usec: number) => `usage_usec 9000000\nuser_usec 6000000\nsystem_usec 3000000\nnr_periods 500\nnr_throttled ${periods}\nthrottled_usec ${usec}\n`;
const v1 = (periods: number, nsec: number) => `nr_periods 500\nnr_throttled ${periods}\nthrottled_time ${nsec}\n`;

function block(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end);
}

describe('parseCpuStat', () => {
  it('reads cgroup v2, with throttled_usec', () => {
    expect(parseCpuStat(v2(12, 3_400_000))).toEqual({ periods: 12, ms: 3400 });
  });

  it('reads cgroup v1, with throttled_time in ns', () => {
    expect(parseCpuStat(v1(7, 2_500_000_000))).toEqual({ periods: 7, ms: 2500 });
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

  /** Starts a watcher on a real pino logger and lets it tick and take its first cpu.stat snapshot. */
  async function watch(cpuStatPaths: string[]) {
    const logStream = new Writable({ write(chunk, _enc, cb) { lines.push(JSON.parse(String(chunk))); cb(); } });
    const app = Fastify({ logger: { level: 'info', stream: logStream } });
    stop = startStallWatch(app.log, { cpuStatPaths });
    await sleep(250);
  }

  it('writes one warning for a long block, with the stall, the CPU time and the throttling in it', async () => {
    const path = join(dir, 'cpu.stat');
    writeFileSync(path, v2(2, 1_000_000));
    await watch([join(dir, 'not-there'), path]);
    writeFileSync(path, v2(5, 1_300_000));
    block(700);
    await sleep(300);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 40, throttledPeriods: 3, throttledMs: 300 });
    expect(lines[0]!['stalledMs']).toBeGreaterThan(500);
    expect(lines[0]!['cpuUserMs']).toEqual(expect.any(Number));
    expect(lines[0]!['cpuSystemMs']).toEqual(expect.any(Number));
    expect((lines[0]!['cpuUserMs'] as number) + (lines[0]!['cpuSystemMs'] as number)).toBeGreaterThan(0);
  });

  it('writes nothing for a short block', async () => {
    await watch([join(dir, 'not-there')]);
    block(100);
    await sleep(300);
    expect(lines).toEqual([]);
  });

  it('leaves the throttle fields out and says so when cpu.stat cannot be read', async () => {
    await watch([join(dir, 'not-there')]);
    block(700);
    await sleep(300);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ throttle: 'unavailable' });
    expect(lines[0]).not.toHaveProperty('throttledPeriods');
    expect(lines[0]).not.toHaveProperty('throttledMs');
    expect(lines[0]!['stalledMs']).toBeGreaterThan(500);
  });
});
