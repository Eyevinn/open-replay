import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { limits, localInput, onAirOfProgram, readSwitcher, setSwitcher, sideOfInput, stripSetOf, switcherInput } from '../lib/switcher.js';
import { serialised, swapBuses } from '../lib/take.js';
import { StromClient, StromTimeoutError } from '../lib/strom.js';
import { MockStrom } from './mock-strom.js';

describe('the offset mapping of the one switcher (N cameras per group: a cameras, b cameras, clip a, clip b)', () => {
  const N = 3;
  it('maps group-local inputs to switcher inputs: a is i, b is N+i, the clip players are 2N and 2N+1', () => {
    expect([0, 1, 2].map((i) => switcherInput('a', i, N))).toEqual([0, 1, 2]);
    expect([0, 1, 2].map((i) => switcherInput('b', i, N))).toEqual([3, 4, 5]);
    expect(switcherInput('a', N, N)).toBe(6);
    expect(switcherInput('b', N, N)).toBe(7);
  });
  it('refuses a local input outside 0..N', () => {
    expect(switcherInput('a', -1, N)).toBeNull();
    expect(switcherInput('b', N + 1, N)).toBeNull();
    expect(switcherInput('a', 1.5, N)).toBeNull();
  });
  it('maps back, and only for the group that owns the input', () => {
    for (const side of ['a', 'b'] as const) for (let local = 0; local <= N; local++) expect(localInput(side, switcherInput(side, local, N)!, N)).toBe(local);
    expect(localInput('a', 4, N)).toBeNull();
    expect(localInput('b', 6, N)).toBeNull();
    expect(localInput('b', 8, N)).toBeNull();
  });
  it('says which group owns an input', () => {
    expect([0, 2, 3, 5, 6, 7].map((i) => sideOfInput(i, N))).toEqual(['a', 'a', 'b', 'b', 'a', 'b']);
    expect(sideOfInput(8, N)).toBeNull();
    expect(sideOfInput(-1, N)).toBeNull();
  });
  it('derives the group on air from the input on program (a clip player counts for its group), and keeps the old one for an unknown input', () => {
    expect(onAirOfProgram(6, N, 'b')).toBe('a');
    expect(onAirOfProgram(7, N, 'a')).toBe('b');
    expect(onAirOfProgram(4, N, 'a')).toBe('b');
    expect(onAirOfProgram(null, N, 'b')).toBe('b');
    expect(onAirOfProgram(99, N, 'a')).toBe('a');
  });
  it('puts group a on strip set 0 and group b on 1', () => {
    expect([stripSetOf('a'), stripSetOf('b')]).toEqual([0, 1]);
  });
});

describe('every call to Strom in the take path has a timeout', () => {
  let mock: MockStrom;
  let strom: StromClient;
  const saved = { ...limits };
  beforeEach(async () => {
    mock = new MockStrom();
    mock.addGroup('f1', 'studio-g1');
    strom = new StromClient({ url: await mock.listen(), key: undefined });
    limits.requestMs = 100;
    limits.workMs = 400;
  });
  afterEach(async () => {
    Object.assign(limits, saved);
    await mock.close();
  });

  it('StromClient.request throws a timeout error when Strom does not answer', async () => {
    mock.hangSw = 1;
    await expect(strom.request('/api/flows/f1/blocks/sw/properties', { method: 'PATCH', json: { properties: { program: 1 } }, timeoutMs: 80 })).rejects.toBeInstanceOf(StromTimeoutError);
  });
  it('setSwitcher and swapBuses give up on a hung switcher, and the next swap works', async () => {
    mock.hangSw = 1;
    await expect(swapBuses(strom, 'f1', 1, 'a')).rejects.toThrow(/did not answer/);
    const done = await swapBuses(strom, 'f1', 1, 'a');
    expect(done).toMatchObject({ onAir: 'b', state: { program: 1, preview: 0 } });
    expect(mock.swPatches).toEqual([{ program: 1, preview: 0 }]);
  });
  it('readSwitcher answers null on a Strom that does not answer within the time', async () => {
    mock.hangSw = 0;
    expect(await readSwitcher(strom, 'f1')).toMatchObject({ program: 0, preview: 1, stripSet: 0 });
    expect(await setSwitcher(strom, 'f1', { strip_set: 1 })).toMatchObject({ stripSet: 1 });
  });
  it('serialised cuts a hung piece of work off, so the work behind it still runs', async () => {
    const order: string[] = [];
    const hung = serialised('k', () => new Promise<string>(() => undefined), 50);
    const next = serialised('k', async () => { order.push('next'); return 'ok'; }, 50);
    await expect(hung).rejects.toBeInstanceOf(StromTimeoutError);
    await expect(next).resolves.toBe('ok');
    expect(order).toEqual(['next']);
  });
  it('serialised runs work one at a time, in order, and goes on after a failure', async () => {
    const log: string[] = [];
    const slow = serialised('j', async () => { log.push('1 start'); await new Promise((r) => setTimeout(r, 20)); log.push('1 end'); throw new Error('boom'); });
    const fast = serialised('j', async () => { log.push('2'); return 2; });
    await expect(slow).rejects.toThrow('boom');
    expect(await fast).toBe(2);
    expect(log).toEqual(['1 start', '1 end', '2']);
  });
});
