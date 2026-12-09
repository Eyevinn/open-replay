import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PlaylistRunner, RunnerStateError, type ReplayLink, type RunnerItem, type RunnerStatus } from '../lib/playlist-runner.js';
import { readClipState, readEvent, StromReplayLink } from '../lib/replay-link.js';
import { StromClient } from '../lib/strom.js';
import { MockStrom } from './mock-strom.js';

const sec = (s: number) => (BigInt(s) * 1_000_000_000n).toString();
const T0 = 1_800_000_000;
/** Three clips of 4, 6 and 2 seconds. */
const items: RunnerItem[] = [
  { clipId: 'clip:a', name: 'A', source: 'tams+https://g/flows/cam1', inT: sec(T0), outT: sec(T0 + 4), speed: 1, audio: true },
  { clipId: 'clip:b', name: 'B', source: 'tams+https://g/flows/cam2', inT: sec(T0 + 10), outT: sec(T0 + 16), speed: 0.5, audio: false },
  { clipId: 'clip:c', name: 'C', source: 'tams+https://g/flows/cam1', inT: sec(T0 + 20), outT: sec(T0 + 22), speed: 1, audio: true },
];

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

let mock: MockStrom;
let strom: StromClient;
const GROUP = 'studio-g1-a';
const link = () => new StromReplayLink(strom, 'f1', GROUP, 50);

async function setup(opts: ConstructorParameters<typeof MockStrom>[0] = {}) {
  mock = new MockStrom(opts);
  mock.addGroup('f1', GROUP);
  strom = new StromClient({ url: await mock.listen(), key: undefined });
}
afterEach(async () => {
  await mock?.close();
});

describe('playlist runner against the mock Strom', () => {
  beforeEach(() => setup());

  it('plays the items in order with no gap, queueing only two ahead', async () => {
    const seen: RunnerStatus[] = [];
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, onChange: (s) => seen.push(s) });
    await runner.start();
    expect(mock.commands.map((c) => c['cmd'])).toEqual(['cue', 'play', 'cue_next', 'cue_next']);
    await until(() => runner.status().state === 'finished');
    expect(mock.happened).toEqual([0, 1, 2].flatMap((n) => [`item_started:${n}`, `ended:${n}`]).map((e) => e.replace(/:(\d)/, (_, n) => `:${runnerRef(mock, n)}`)));
    expect(Math.max(...seen.map((s) => s.queued))).toBeLessThanOrEqual(2);
    expect(runner.status()).toMatchObject({ state: 'finished', total: 3, index: 2 });
  });

  it('is stopped, not failed, when the operator takes the player live', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await strom.request(`/api/replay/f1/${GROUP}/command`, { method: 'POST', json: { cmd: 'live' } });
    await until(() => runner.status().state !== 'running');
    expect(runner.status()).toMatchObject({ state: 'stopped' });
    expect(runner.status().error).toBeUndefined();
  });

  it('sends each item with its own source, range and speed, and holds the last frame', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    const queued = mock.commands.filter((c) => c['cmd'] === 'cue_next');
    expect(queued[0]).toMatchObject({ source: items[1]!.source, in: { t: items[1]!.inT }, out: { t: items[1]!.outT }, speed: 0.5, end_action: 'freeze' });
    expect(mock.commands[0]).toMatchObject({ cmd: 'cue', source: items[0]!.source, end_action: 'freeze' });
  });

  it('sends each entry\'s audio switch as the entry starts (ADR-0015), and keeps playing when Strom refuses the command', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    await until(() => mock.audioCommands.length === 3);
    expect(mock.audioCommands.map((c) => c['on'])).toEqual([true, false, true]);
    // Only the first goes between its cue and its play; the queued ones are sent as they start, never in a cue_next.
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next').every((c) => !('audio' in c))).toBe(true);
    const refusing = { setAudio: () => Promise.reject(new Error('unknown cmd audio')) } as unknown as ReplayLink;
    const l = link();
    const wrapped = Object.assign(Object.create(l), { setAudio: refusing.setAudio });
    const again = new PlaylistRunner(wrapped as ReplayLink, items, { pollMs: 0 });
    await again.start();
    await until(() => again.status().state === 'finished');
  });

  it('gives the last item the playlist\'s end action and no other', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, endAction: 'live' });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    const actions = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next').map((c) => c['end_action']);
    expect(actions).toEqual(['freeze', 'freeze', 'live']);
  });

  it('never has more queued than it was asked to, on a longer playlist', async () => {
    const long = Array.from({ length: 8 }, (_, i) => ({ ...items[2]!, clipId: `clip:${i}` }));
    const seen: RunnerStatus[] = [];
    const runner = new PlaylistRunner(link(), long, { pollMs: 0, ahead: 2, onChange: (s) => seen.push(s) });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    expect(Math.max(...seen.map((s) => s.queued))).toBe(2);
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next')).toHaveLength(7);
    expect(new Set(mock.commands.filter((c) => c['client_ref']).map((c) => c['client_ref'])).size).toBe(8); // each item sent once
  });

  it('refuses an empty playlist', async () => {
    await expect(new PlaylistRunner(link(), [], { pollMs: 0 }).start()).rejects.toThrow(/no clips/);
  });

  it('stops: clears the player and ignores what comes later', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await runner.stop();
    // `uncue` alone keeps the queue and the speed: the queue is cleared first and the player paused last.
    expect(mock.commands.slice(-3)).toMatchObject([{ cmd: 'clear_queue' }, { cmd: 'uncue' }, { cmd: 'pause' }]);
    expect(mock.waiting(GROUP)).toBe(0);
    expect(mock.playingRef(GROUP)).toBeNull();
    expect(runner.status().state).toBe('stopped');
    await new Promise((r) => setTimeout(r, 100));
    expect(runner.status().state).toBe('stopped');
  });

  it('fails clearly when Strom refuses a command', async () => {
    const bad = [{ ...items[0]!, outT: items[0]!.inT }];
    const runner = new PlaylistRunner(link(), bad, { pollMs: 0 });
    await expect(runner.start()).rejects.toThrow(/refused cue.*out is not after in/);
    expect(runner.status()).toMatchObject({ state: 'failed' });
  });

  it('loops by queueing the first item again, and stops when told to', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, endAction: 'loop' });
    await runner.start();
    await until(() => (runner.status().round ?? 0) >= 1);
    expect(runner.status().state).toBe('running');
    await runner.stop();
  });
});

describe('playlist runner when events are lost', () => {
  it('keeps the queue filled and notices the end by reading the state', async () => {
    await setup({ dropEvents: true });
    const runner = new PlaylistRunner(link(), items, { pollMs: 10 });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next')).toHaveLength(2);
  });
});

describe('playlist runner against other behaviour of Strom', () => {
  it('notices the end by reading the state when the player releases its cue at the end', async () => {
    await setup({ dropEvents: true, holdAtEnd: false });
    const runner = new PlaylistRunner(link(), items, { pollMs: 10 });
    await runner.start();
    await until(() => runner.status().state === 'finished');
  });

  it('fails when Strom cannot switch to an item\'s source, and says which item', async () => {
    await setup({ failSource: items[1]!.source });
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().state === 'failed');
    expect(runner.status().error).toMatch(/item 2 \(B\)/);
  });
});

describe('what the link reads from Strom', () => {
  it('reads the held clip, the number waiting and the speed from the state', () => {
    expect(readClipState({ queue: { clip_ref: 'r-1', waiting: 2 }, motion: { speed: 0.5 } })).toMatchObject({ currentRef: 'r-1', queued: 2, speed: 0.5, cursor: null, cueIn: null, cueOut: null });
    expect(readClipState({ queue: { clip_ref: null, waiting: 0 }, motion: null })).toMatchObject({ currentRef: null, queued: 0, speed: null });
    // The names it used to guess are gone: they do not exist.
    expect(readClipState({ queue: { current_ref: 'r-2', length: 3 }, current_ref: 'r-2' })).toMatchObject({ currentRef: null, queued: null, speed: null });
  });

  it('reads the cursor and the cue\'s in and out as the instants Strom gives them', () => {
    const body = { queue: { clip_ref: 'r-1', waiting: 0 }, motion: { speed: 0, cursor: { at: { t: '150', utc: 'x' } }, cue: { in: { t: '100', utc: 'x' }, out: { t: '200', utc: 'x' }, end_action: 'freeze' } } };
    expect(readClipState(body)).toEqual({ currentRef: 'r-1', queued: 0, speed: 0, cursor: '150', cueIn: '100', cueOut: '200', switching: false });
    // A player that is still switching to a new source reports `pending_source`; once it has the frame that is null again.
    expect(readClipState({ ...body, angles: [{ block: 'clipA', pending_source: 'tams+https://gw/flows/x' }] }).switching).toBe(true);
    expect(readClipState({ ...body, angles: [{ block: 'clipA', pending_source: null }] }).switching).toBe(false);
    expect(readClipState({ motion: { speed: 1, cue: { in: '100', out: '200' } } })).toMatchObject({ cursor: null, cueIn: null, cueOut: null }); // plain strings are not Strom's shape
  });

  it('reads events by their name, and a lagged message', () => {
    expect(readEvent('{"type":"event","event_seq":42,"event":"item_started","cause":"cue_end","client_ref":"clip-18","waiting":0}')).toEqual({ type: 'item_started', clientRef: 'clip-18', seq: 42 });
    expect(readEvent('{"type":"event","event_seq":41,"event":"ended","cause":"cue_end","client_ref":"clip-17"}')).toMatchObject({ type: 'ended', clientRef: 'clip-17' });
    expect(readEvent('{"type":"event","event":"source_failed","client_ref":"clip-19"}')).toMatchObject({ type: 'source_failed' });
    expect(readEvent('{"type":"event","event":"ended"}')).toMatchObject({ clientRef: null }); // no client_ref when none was given
    expect(readEvent('{"type":"event","event":"live","client_ref":"tijzv-5"}')).toMatchObject({ type: 'live', clientRef: 'tijzv-5' });
    expect(readEvent('{"type":"event","event":"source_changed","client_ref":"x"}')).toBeNull();
    expect(readEvent('{"type":"lagged"}')).toBe('lagged');
    expect(readEvent('{"type":"ended","client_ref":"r-1"}')).toBeNull(); // the old shape
    expect(readEvent('{"type":"state"}')).toBeNull();
    expect(readEvent('not json')).toBeNull();
  });
});

/** The ref the runner gave item `n`, read back from what the mock saw. */
function runnerRef(m: MockStrom, n: string): string {
  const cmd = m.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next')[Number(n)];
  return String(cmd?.['client_ref']);
}

const cmds = () => mock.commands.map((c) => c['cmd']);
const heldAt = (runner: PlaylistRunner, index: number) => until(() => runner.status().state === 'held' && runner.status().index === index);

describe('start index', () => {
  beforeEach(() => setup());

  it('plays from a middle entry and cues nothing before it', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, startIndex: 1 });
    await runner.start();
    expect(runner.status()).toMatchObject({ index: 1, state: 'running' });
    await until(() => runner.status().state === 'finished');
    const cued = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
    expect(cued.map((c) => c['source'])).toEqual([items[1]!.source, items[2]!.source]);
    expect(mock.commands.some((c) => (c['in'] as { t: string } | undefined)?.t === items[0]!.inT)).toBe(false);
  });

  it('refuses an index outside the playlist before sending anything', async () => {
    for (const startIndex of [-1, 1.5, 3]) {
      await expect(new PlaylistRunner(link(), items, { pollMs: 0, startIndex }).start()).rejects.toThrow(/start index/);
    }
    expect(mock.commands).toEqual([]);
  });
});

describe('auto-play off: hold at each Out', () => {
  beforeEach(() => setup());

  it('cues one entry at a time with freeze, queues nothing, holds at the Out and steps with next at the entry\'s speed', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, autoPlay: false });
    await runner.start();
    expect(cmds()).toEqual(['cue', 'play']);
    expect(mock.commands[0]).toMatchObject({ end_action: 'freeze', source: items[0]!.source });
    await heldAt(runner, 0);
    expect(runner.status()).toMatchObject({ state: 'held', autoPlay: false, queued: 0 });
    expect(cmds()).toEqual(['cue', 'play']); // nothing started the second entry

    await runner.next();
    expect(mock.commands.slice(-2)).toMatchObject([{ cmd: 'cue', source: items[1]!.source, end_action: 'freeze' }, { cmd: 'play', speed: 0.5 }]);
    expect(runner.status()).toMatchObject({ state: 'running', index: 1 });
    await heldAt(runner, 1);
    await runner.next();
    await heldAt(runner, 2);
    expect(cmds().filter((c) => c === 'cue_next')).toHaveLength(0);
    expect(mock.commands.filter((c) => c['cmd'] === 'cue').map((c) => c['end_action'])).toEqual(['freeze', 'freeze', 'freeze']);
  });

  it('sets the audio of an entry before it plays, also when stepped with next', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, autoPlay: false });
    await runner.start();
    expect(mock.audioCommands.map((c) => c['on'])).toEqual([true]);
    await heldAt(runner, 0);
    await runner.next();
    expect(mock.audioCommands.map((c) => c['on'])).toEqual([true, false]);
  });

  it('on the last entry, next freezes and finishes', async () => {
    const runner = new PlaylistRunner(link(), [items[2]!], { pollMs: 0, autoPlay: false, endAction: 'freeze' });
    await runner.start();
    await heldAt(runner, 0);
    const before = mock.commands.length;
    await runner.next();
    expect(runner.status()).toMatchObject({ state: 'finished' });
    expect(mock.commands).toHaveLength(before); // it stays on the last frame
  });

  it('on the last entry, next goes live and finishes when the end action is live', async () => {
    const runner = new PlaylistRunner(link(), [items[2]!], { pollMs: 0, autoPlay: false, endAction: 'live' });
    await runner.start();
    await heldAt(runner, 0);
    await runner.next();
    expect(mock.commands.at(-1)).toMatchObject({ cmd: 'live' });
    expect(runner.status()).toMatchObject({ state: 'finished' });
  });

  it('on the last entry, next goes back to entry 0 when the end action is loop, even before the start index', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, autoPlay: false, endAction: 'loop', startIndex: 2 });
    await runner.start();
    await heldAt(runner, 2);
    await runner.next();
    expect(mock.commands.slice(-2)).toMatchObject([{ cmd: 'cue', source: items[0]!.source }, { cmd: 'play', speed: 1 }]);
    expect(runner.status()).toMatchObject({ state: 'running', index: 0, round: 1 });
    await runner.stop();
  });

  it('refuses next when the run is not held', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, autoPlay: false });
    await runner.start();
    await expect(runner.next()).rejects.toBeInstanceOf(RunnerStateError);
    await runner.stop();
    await expect(runner.next()).rejects.toBeInstanceOf(RunnerStateError);
  });

  it('holds from the state when the ended event is lost', async () => {
    await mock.close();
    await setup({ dropEvents: true });
    const runner = new PlaylistRunner(link(), items, { pollMs: 10, autoPlay: false });
    await runner.start();
    await heldAt(runner, 0);
    expect(runner.status().state).toBe('held');
  });

  it('holds from the state when the player released its cue at the end and the event is lost', async () => {
    await mock.close();
    await setup({ dropEvents: true, holdAtEnd: false });
    const runner = new PlaylistRunner(link(), items, { pollMs: 10, autoPlay: false });
    await runner.start();
    await heldAt(runner, 0);
  });

  it('does not hold a run that is paused halfway, however long the poll sees it still', async () => {
    await mock.close();
    await setup({ dropEvents: true });
    const runner = new PlaylistRunner(link(), items, { pollMs: 10, autoPlay: false });
    await runner.start();
    await runner.pause();
    await new Promise((r) => setTimeout(r, 120));
    expect(runner.status().state).toBe('paused');
    await runner.stop();
  });
});

describe('pause and resume', () => {
  beforeEach(() => setup());

  it('pauses with Strom pause, keeps the queue and the position, and resumes with play at the entry\'s speed', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 10, startIndex: 1 });
    await runner.start();
    expect(mock.waiting(GROUP)).toBe(1);
    await runner.pause();
    expect(mock.commands.at(-1)).toEqual({ cmd: 'pause' });
    expect(runner.status().state).toBe('paused');
    const at = (await link().state()).cursor;
    await new Promise((r) => setTimeout(r, 150)); // longer than the entry takes to play
    expect((await link().state()).cursor).toBe(at);
    expect(runner.status()).toMatchObject({ state: 'paused', index: 1 }); // the poll did not finish it
    expect(mock.waiting(GROUP)).toBe(1);

    await runner.resume();
    expect(mock.commands.at(-1)).toEqual({ cmd: 'play', speed: 0.5 });
    expect(runner.status().state).toBe('running');
    await until(() => runner.status().state === 'finished');
    expect(runner.status().index).toBe(2); // the queued entry played after the resumed one
  });

  it('answers a call in the wrong state with an error and sends nothing', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    const sent = mock.commands.length;
    await expect(runner.resume()).rejects.toBeInstanceOf(RunnerStateError);
    await runner.pause();
    await expect(runner.pause()).rejects.toBeInstanceOf(RunnerStateError);
    expect(mock.commands).toHaveLength(sent + 1);
    await runner.stop();
    await expect(runner.pause()).rejects.toBeInstanceOf(RunnerStateError);
  });
});

describe('stop', () => {
  beforeEach(() => setup());
  const sequence = [{ cmd: 'clear_queue' }, { cmd: 'uncue' }, { cmd: 'pause' }];

  it('works from paused', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await runner.pause();
    await runner.stop();
    expect(mock.commands.slice(-3)).toMatchObject(sequence);
    expect(runner.status().state).toBe('stopped');
  });

  it('works from held', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, autoPlay: false });
    await runner.start();
    await heldAt(runner, 0);
    await runner.stop();
    expect(mock.commands.slice(-3)).toMatchObject(sequence);
    expect(runner.status().state).toBe('stopped');
  });
});

describe('playhead, read from Strom\'s state', () => {
  beforeEach(() => setup());

  it('is null before there is a cursor, and after a stop', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    expect(await runner.playhead()).toBeNull(); // nothing cued: no motion
    await runner.start();
    await runner.stop();
    expect(await runner.playhead()).toBeNull();
  });

  it('gives whole, non-negative milliseconds that add up to the entry, and the rest of the playlist', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await new Promise((r) => setTimeout(r, 30));
    await runner.pause(); // a still cursor to read
    const p = (await runner.playhead())!;
    for (const v of Object.values(p)) expect(Number.isInteger(v) && v >= 0).toBe(true);
    expect(p.entryElapsedMs).toBeGreaterThan(0);
    expect(p.entryElapsedMs + p.entryRemainingMs).toBeGreaterThanOrEqual(3999);
    expect(p.entryElapsedMs + p.entryRemainingMs).toBeLessThanOrEqual(4001);
    // B is 6 s at 0.5 = 12 s and C is 2 s: 14 s behind this entry.
    expect(p.playlistRemainingMs - p.entryRemainingMs).toBe(14000);
    expect(await runner.playhead()).toEqual(p); // paused: it does not move
    await runner.stop();
  });

  it('uses the entry\'s own speed, also while paused (when the state\'s speed is 0)', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, autoPlay: false, startIndex: 1 });
    await runner.start();
    await new Promise((r) => setTimeout(r, 30));
    await runner.pause();
    expect((await link().state()).speed).toBe(0);
    const p = (await runner.playhead())!;
    expect(p.entryElapsedMs + p.entryRemainingMs).toBeGreaterThanOrEqual(11999); // 6 s at half speed
    expect(p.entryElapsedMs + p.entryRemainingMs).toBeLessThanOrEqual(12001);
    expect(p.playlistRemainingMs - p.entryRemainingMs).toBe(2000);
    await runner.stop();
  });

  it('is nothing left of the entry while held, with the later entries still to play', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, autoPlay: false });
    await runner.start();
    await heldAt(runner, 0);
    expect(await runner.playhead()).toEqual({ entryElapsedMs: 4000, entryRemainingMs: 0, playlistRemainingMs: 14000 });
    await runner.next();
    await heldAt(runner, 1);
    expect(await runner.playhead()).toEqual({ entryElapsedMs: 12000, entryRemainingMs: 0, playlistRemainingMs: 2000 });
    await runner.next();
    await heldAt(runner, 2);
    expect(await runner.playhead()).toEqual({ entryElapsedMs: 2000, entryRemainingMs: 0, playlistRemainingMs: 0 });
  });
});
