import { describe, expect, it, vi } from 'vitest';
import { before, startRetention, trimStore } from '../lib/tams-retention.js';

const store = (ids: string[], status = 202) => ({ get: vi.fn(async () => ids.map((id) => ({ id }))) as never, delete: vi.fn(async (_: string) => status) });

describe('TAMS retention', () => {
  it('writes a timerange that ends, exclusive, at the cutoff', () => {
    expect(before(1_796_058_423_250)).toBe('_1796058423:250000000)');
  });

  it('asks the gateway to delete what is older than the cutoff, in every flow', async () => {
    const s = store(['a', 'b']);
    const now = 1_796_060_000_000;
    expect(await trimStore(s, 30, now)).toBe(2);
    expect(s.delete.mock.calls.map((c) => decodeURIComponent(c[0]))).toEqual([
      `/flows/a/segments?timerange=_${(now - 1_800_000) / 1000}:0)`,
      `/flows/b/segments?timerange=_${(now - 1_800_000) / 1000}:0)`,
    ]);
  });

  it('does not count a flow the gateway refused', async () => {
    expect(await trimStore(store(['a'], 403), 30)).toBe(0);
  });

  it('logs a failed pass and keeps going', async () => {
    const log = vi.fn();
    const stop = startRetention({ get: async () => Promise.reject(new Error('down')), delete: async () => 202 }, 30, log, 10_000);
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('TAMS retention pass failed: down'));
    stop();
  });
});
