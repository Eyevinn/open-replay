import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PlaylistRunner, RunnerStateError, type ReplayLink, type RunnerItem, type RunnerStatus } from '../lib/playlist-runner.js';
import { readClipState, readEvent, StromReplayLink } from '../lib/replay-link.js';
import { StromClient } from '../lib/strom.js';
import { MockStrom } from './mock-strom.js';

const sec = (s: number) => (BigInt(s) * 1_000_000_000n).toString();
const T0 = 1_800_000_000;
/** Three clips of 4, 6 and 2 seconds. */
const items: RunnerItem[] = [
  { entryId: 'e-a', enabled: true, clipId: 'clip:a', name: 'A', source: 'tams+https://g/flows/cam1', inT: sec(T0), outT: sec(T0 + 4), speed: 1, audio: true },
  { entryId: 'e-b', enabled: true, clipId: 'clip:b', name: 'B', source: 'tams+https://g/flows/cam2', inT: sec(T0 + 10), outT: sec(T0 + 16), speed: 0.5, audio: false },
  { entryId: 'e-c', enabled: true, clipId: 'clip:c', name: 'C', source: 'tams+https://g/flows/cam1', inT: sec(T0 + 20), outT: sec(T0 + 22), speed: 1, audio: true },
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

describe('playlist runner on a Strom without channel selection (#186)', () => {
  beforeEach(() => setup({ refuseAudioTracks: true }));

  it('sends the entry\'s on/off alone: an empty list is silent, any other list is heard, and a warning says so', async () => {
    const warnings: string[] = [];
    const listed = [{ ...items[0]!, audioChannels: [0, 2] }, { ...items[1]!, audio: false, audioChannels: [] }, items[2]!];
    const runner = new PlaylistRunner(link(), listed, { pollMs: 0, warn: (m) => warnings.push(m) });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    await until(() => mock.audioAccepted.length === 3);
    expect(mock.audioAccepted).toEqual([{ cmd: 'audio', on: true }, { cmd: 'audio', on: false }, { cmd: 'audio', on: true }]);
    expect(warnings.filter((w) => w.includes('does not take audio channels'))).toHaveLength(2); // the entry with no list is sent as it is
  });

  it('ends on audio on after a single clip with audio off, when the playlist entry has audio on', async () => {
    await link().setAudio!(false);
    const runner = new PlaylistRunner(link(), [{ ...items[0]!, audioChannels: [1] }], { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    expect(mock.audioAccepted.at(-1)).toEqual({ cmd: 'audio', on: true });
  });

  it('keeps playing and warns when the on/off fallback is refused too', async () => {
    const warnings: string[] = [];
    const l = link();
    const wrapped = Object.assign(Object.create(l), { setAudio: () => Promise.reject(new Error('Strom refused audio on both')) });
    const runner = new PlaylistRunner(wrapped as ReplayLink, [{ ...items[0]!, audioChannels: [0] }], { pollMs: 0, warn: (m) => warnings.push(m) });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    await until(() => warnings.length === 2); // the entry's audio, and the reset when the run ended (#200)
  });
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

  it('plays the same clip on two rows in a row, in order, naming each row\'s entryId in turn (#300)', async () => {
    const rows: RunnerItem[] = [items[0]!, { ...items[0]!, entryId: 'e-a2' }, { ...items[0]!, entryId: 'e-a3', enabled: false }, { ...items[1]!, entryId: 'e-b' }];
    const named: string[] = [];
    const runner = new PlaylistRunner(link(), rows, { pollMs: 0, onChange: (s) => { if (s.entryId && named.at(-1) !== s.entryId) named.push(s.entryId); } });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    expect(named).toEqual(['e-a', 'e-a2', 'e-b']);
    const cued = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next');
    expect(cued.map((c) => c['source'])).toEqual([items[0]!.source, items[0]!.source, items[1]!.source]);
    expect(new Set(cued.map((c) => c['client_ref'])).size).toBe(3);
    expect(mock.happened).toEqual(cued.flatMap((c) => [`item_started:${String(c['client_ref'])}`, `ended:${String(c['client_ref'])}`]));
  });

  it('is stopped, not failed, when the operator takes the player live', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await strom.request(`/api/replay/f1/${GROUP}/command`, { method: 'POST', json: { cmd: 'live' } });
    await until(() => runner.status().state !== 'running');
    expect(runner.status()).toMatchObject({ state: 'stopped' });
    expect(runner.status().error).toBeUndefined();
  });

  it('sends each entry\'s channels with the audio command as it starts, and no list for an entry that has none (ADR-0022)', async () => {
    const listed = [{ ...items[0]!, audioChannels: [0, 2] }, { ...items[1]!, audio: false, audioChannels: [] }, items[2]!];
    const runner = new PlaylistRunner(link(), listed, { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    await until(() => mock.audioCommands.length === 3);
    expect(mock.audioCommands).toEqual([
      { cmd: 'audio', on: true, audio_tracks: [0, 2] },
      { cmd: 'audio', on: false, audio_tracks: [] },
      { cmd: 'audio', on: true },
    ]);
  });

  it('sends each item with its own source, range and speed, and holds the last frame', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    const queued = mock.commands.filter((c) => c['cmd'] === 'cue_next');
    expect(queued[0]).toMatchObject({ source: items[1]!.source, in: { t: items[1]!.inT }, out: { t: items[1]!.outT }, speed: 0.5, end_action: 'freeze' });
    expect(mock.commands[0]).toMatchObject({ cmd: 'cue', source: items[0]!.source, end_action: 'freeze' });
  });

  it('sends each entry\'s audio switch as the entry starts (ADR-0018), and keeps playing when Strom refuses the command', async () => {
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

  it('logs a refused audio command and keeps playing (#186)', async () => {
    const warnings: string[] = [];
    const wrapped = Object.assign(Object.create(link()), { setAudio: () => Promise.reject(new Error('Strom refused audio')) });
    const runner = new PlaylistRunner(wrapped as ReplayLink, items, { pollMs: 0, warn: (m) => warnings.push(m) });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('Strom refused audio');
  });

  it('gives the last item the playlist\'s end action and no other', async () => {
    const runner = new PlaylistRunner(link(), items, { pollMs: 0, endAction: 'live' });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    const actions = mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next').map((c) => c['end_action']);
    expect(actions).toEqual(['freeze', 'freeze', 'live']);
  });

  it('never has more queued than it was asked to, on a longer playlist', async () => {
    const long = Array.from({ length: 8 }, (_, i) => ({ ...items[2]!, entryId: `e-${i}`, clipId: `clip:${i}` }));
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
    expect(runner.status().error).toMatch(/entry 2 \(B\)/);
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
    expect(readClipState(body)).toEqual({ currentRef: 'r-1', queued: 0, speed: 0, cursor: '150', cueIn: '100', cueOut: '200', switching: false, onAirAt: null });
    expect(readClipState({ ...body, on_air: { at: { t: '100', utc: 'x' } } }).onAirAt).toBe('100');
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

// ---- a running playlist takes edits (#95) ----

/** An entry of `len` seconds: its range starts at `at` s, so every entry's range is its own. */
const entry = (id: string, at: number, len = 4, extra: Partial<RunnerItem> = {}): RunnerItem => ({
  entryId: `e-${id}`, enabled: true, clipId: `clip:${id}`, name: id.toUpperCase(), source: 'tams+https://g/flows/cam1', inT: sec(T0 + at), outT: sec(T0 + at + len), speed: 1, audio: true, ...extra,
});
const A = entry('a', 0), B = entry('b', 10), C = entry('c', 20), D = entry('d', 30);
const mod = (e: RunnerItem, extra: Partial<RunnerItem>): RunnerItem => ({ ...e, ...extra });

/** What Strom started, as `<pass>:<entryId>` in order. */
const started = () => mock.happened.filter((h) => h.startsWith('item_started:')).map((h) => h.slice('item_started:'.length).replace(/^[a-z0-9]+-/, '').replace(/^(\d+)-e-/, '$1:'));
/** What was sent to the queue after the last `clear_queue`, as `<pass>:<entryId>`. */
const queuedAfterClear = () => {
  const at = mock.commands.map((c) => c['cmd']).lastIndexOf('clear_queue');
  return mock.commands.slice(at + 1).filter((c) => c['cmd'] === 'cue_next').map((c) => String(c['client_ref']).replace(/^[a-z0-9]+-/, '').replace(/^(\d+)-e-/, '$1:'));
};

describe('a reorder while Strom prepares a queued clip on another camera (#155)', () => {
  const onB = (e: RunnerItem) => mod(e, { source: 'tams+https://g/flows/cam2' });

  it('does not fail the run when clearing the queue drops the prepared lane: source_failed "its clip left the queue"', async () => {
    await setup({ timeScale: 0.15, prepareEarly: true });
    const [a, b, c] = [A, onB(B), C];
    const runner = new PlaylistRunner(link(), [a, b, c], { pollMs: 0 });
    await runner.start();
    await runner.update([a, c, b]); // B, prepared on the other camera, leaves the queue and is queued again behind C
    await until(() => mock.happened.some((h) => h.startsWith('source_failed:')));
    await new Promise((r) => setTimeout(r, 50)); // the event has reached the runner
    expect(runner.status().state).toBe('running');
    expect(runner.status().error).toBeUndefined();
    await until(() => runner.status().state === 'finished');
    expect(started()).toEqual(['0:a', '0:c', '0:b']);
    expect(runner.status().error).toBeUndefined();
  });

  it('still fails the run on a source_failed with another reason', async () => {
    await setup({ failSource: onB(B).source });
    const runner = new PlaylistRunner(link(), [A, onB(B), C], { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().state === 'failed');
    expect(runner.status().error).toMatch(/entry 2 \(B\)/);
  });

  it('ignores a source_failed that arrives while the rebuild is queueing that entry again', async () => {
    await setup({ timeScale: 0.15 });
    const real = link();
    let handler: ((e: Parameters<Parameters<ReplayLink['subscribe']>[0]>[0]) => void) | null = null;
    const wrapped: ReplayLink = {
      ...real,
      cue: real.cue.bind(real), play: real.play.bind(real), queue: real.queue.bind(real), pause: real.pause.bind(real), live: real.live.bind(real), stop: real.stop.bind(real), state: real.state.bind(real),
      setAudio: real.setAudio?.bind(real), settle: real.settle?.bind(real), awaitCue: real.awaitCue?.bind(real),
      subscribe: (onEvent, onResync) => { handler = onEvent; return real.subscribe(onEvent, onResync); },
      clearQueue: async () => {
        await real.clearQueue();
        const ref = String(mock.commands.filter((c) => c['cmd'] === 'cue_next').map((c) => c['client_ref'])[0]);
        handler?.({ type: 'source_failed', clientRef: ref, seq: null }); // no reason given, but the entry is being queued again
      },
    };
    const runner = new PlaylistRunner(wrapped, [A, B, C], { pollMs: 0 });
    await runner.start();
    await runner.update([A, C, B]);
    expect(runner.status().state).toBe('running');
    await until(() => runner.status().state === 'finished');
    expect(started()).toEqual(['0:a', '0:c', '0:b']);
  });
});

describe('a running playlist takes edits', () => {
  beforeEach(() => setup({ timeScale: 0.15 }));

  it('tracks the playing entry by its id: after a reorder it is the same entry, and the queue is cleared and rebuilt behind it (points 4, 6)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C, D], { pollMs: 0 });
    await runner.start();
    expect(runner.status()).toMatchObject({ entryId: 'e-a', index: 0, total: 4 });
    await runner.update([D, A, C, B]);
    expect(runner.status()).toMatchObject({ entryId: 'e-a', index: 1, queued: 2 });
    expect(mock.commands.map((c) => c['cmd']).slice(-3)).toEqual(['clear_queue', 'cue_next', 'cue_next']);
    expect(queuedAfterClear()).toEqual(['0:c', '0:b']);
    await until(() => runner.status().state === 'finished');
    expect(started()).toEqual(['0:a', '0:c', '0:b']); // D is above the playing entry: passed (point 7)
  });

  it('never interrupts the playing entry: a list that drops it is refused and nothing is sent (point 5)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await runner.start();
    const before = mock.commands.length;
    expect(() => runner.update([B, C])).toThrow(RunnerStateError);
    expect(mock.commands.length).toBe(before);
    expect(runner.status()).toMatchObject({ entryId: 'e-a', total: 3, queued: 2 });
    await until(() => runner.status().state === 'finished');
    expect(started()).toEqual(['0:a', '0:b', '0:c']);
  });

  it('lets a playing entry that is disabled play to its end, then goes on; a disabled entry is never cued (points 2, 5, 14)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await runner.start();
    await runner.update([mod(A, { enabled: false }), B, mod(C, { enabled: false })]);
    expect(runner.status()).toMatchObject({ entryId: 'e-a', index: 0, total: 1 }); // total counts enabled entries only
    await until(() => runner.status().state === 'finished');
    expect(started()).toEqual(['0:a', '0:b']);
    expect(mock.commands.filter((c) => c['cmd'] === 'cue' || c['cmd'] === 'cue_next').map((c) => String(c['client_ref']).replace(/^[a-z0-9]+-0-e-/, ''))).toEqual(['a', 'b', 'c', 'b']); // A, then what was queued (B, C), then B again: C is disabled now
  });

  it('never cues a disabled entry at the start either, and starts on the first enabled one at or after the start index', async () => {
    const runner = new PlaylistRunner(link(), [mod(A, { enabled: false }), B, C], { pollMs: 0, startIndex: 0 });
    await runner.start();
    expect(runner.status()).toMatchObject({ entryId: 'e-b', index: 1, total: 2 });
    await until(() => runner.status().state === 'finished');
    expect(started()).toEqual(['0:b', '0:c']);
    await expect(new PlaylistRunner(link(), [mod(A, { enabled: false })], { pollMs: 0 }).start()).rejects.toThrow(/no clips/);
  });

  it('plays an entry again that was moved from above the playing entry to below it, and passes one moved above it (point 7)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().entryId === 'e-b');
    await runner.update([B, C, A, D]); // A played already and is now below B; D was never played and is below too
    expect(queuedAfterClear()).toEqual(['0:c', '0:a']);
    await until(() => runner.status().state === 'finished');
    expect(started()).toEqual(['0:a', '0:b', '0:c', '0:a', '0:d']);

    mock.happened.length = 0;
    const second = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await second.start();
    await second.update([C, A, B]); // A moved above... the playing entry is A: C is above it, never played, and passed
    await until(() => second.status().state === 'finished');
    expect(started()).toEqual(['0:a', '0:b']);
  });

  it('puts an added entry at the end, and queues it next when the playing entry was the last (point 8)', async () => {
    const runner = new PlaylistRunner(link(), [A, B], { pollMs: 0 });
    await runner.start();
    await runner.update([A, B, C]);
    expect(queuedAfterClear()).toEqual(['0:b', '0:c']);
    await until(() => runner.status().entryId === 'e-b');
    await runner.update([A, B, C, D]);
    expect(queuedAfterClear()).toEqual(['0:c', '0:d']);

    mock.happened.length = 0;
    const last = new PlaylistRunner(link(), [A], { pollMs: 0 });
    await last.start();
    await last.update([A, D]); // the playing entry is the last one: the added entry is queued next
    expect(queuedAfterClear()).toEqual(['0:d']);
    await until(() => last.status().state === 'finished');
    expect(started()).toEqual(['0:a', '0:d']);
  });

  it('ends with the end action when nothing enabled is left after the playing entry (point 9)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await runner.start();
    await runner.update([A, mod(B, { enabled: false }), mod(C, { enabled: false })]);
    expect(runner.status().queued).toBe(0);
    expect(mock.waiting(GROUP)).toBe(0);
    await until(() => runner.status().state === 'finished');
    expect(started()).toEqual(['0:a']);
    expect(mock.commands.map((c) => c['cmd'])).not.toContain('live');

    // With `live`: A was cued to freeze, as it was not the last. It ends the playlist now, so the runner goes live itself.
    mock.commands.length = 0;
    mock.happened.length = 0;
    const live = new PlaylistRunner(link(), [A, B], { pollMs: 0, endAction: 'live' });
    await live.start();
    await live.update([A, mod(B, { enabled: false })]);
    await until(() => live.status().state === 'finished');
    await until(() => mock.commands.at(-1)?.['cmd'] === 'live');
  });

  it('with loop, the end of the list starts a new pass from the list as it is then, passed entries included (point 10)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0, endAction: 'loop' });
    await runner.start();
    await until(() => runner.status().entryId === 'e-b');
    // B is now the last entry: the first entry of the list is queued next, and so is the one after it, in a new pass.
    await runner.update([C, A, B]);
    expect(queuedAfterClear()).toEqual(['1:c', '1:a']);
    await until(() => runner.status().round === 1 && runner.status().entryId === 'e-a');
    expect(started().slice(0, 4)).toEqual(['0:a', '0:b', '1:c', '1:a']);
    // The marks of pass 0 are cleared: B, played in pass 0, plays again in pass 1.
    await until(() => started().length >= 5);
    expect(started()[4]).toBe('1:b');
    await runner.stop();
  });

  it('with loop and the first entries disabled, a rebuild near the end queues the first enabled entry next (point 10)', async () => {
    const runner = new PlaylistRunner(link(), [A, B], { pollMs: 0, endAction: 'loop' });
    await runner.start();
    await until(() => runner.status().entryId === 'e-b');
    await runner.update([mod(C, { enabled: false }), mod(A, { speed: 0.5 }), B]);
    expect(queuedAfterClear()).toEqual(['1:a', '1:b']);
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next').at(-2)).toMatchObject({ speed: 0.5 });
    await runner.stop();
  });

  it('names each item <run>-<pass>-<entryId>, never its position, and the ref stays with the entry after a reorder (point 11)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await runner.start();
    const ref = (c: Record<string, unknown>) => String(c['client_ref']);
    expect(ref(mock.commands[0]!)).toMatch(/^[a-z0-9]+-0-e-a$/);
    const run = ref(mock.commands[0]!).split('-0-e-a')[0];
    const bBefore = ref(mock.commands.find((c) => ref(c).endsWith('-e-b'))!);
    await runner.update([C, A, B]);
    const bAfter = ref(mock.commands.filter((c) => ref(c).endsWith('-e-b')).at(-1)!);
    expect(bBefore).toBe(`${run}-0-e-b`);
    expect(bAfter).toBe(bBefore);
    await runner.stop();
    // The same entry in two passes is two items.
    const loop = new PlaylistRunner(link(), [mod(A, { outT: sec(T0 + 1) })], { pollMs: 0, endAction: 'loop' });
    await loop.start();
    await until(() => (loop.status().round ?? 0) >= 1);
    const refs = new Set(mock.commands.filter((c) => c['client_ref']).map(ref).filter((r) => r.endsWith('-e-a')));
    expect(refs.size).toBeGreaterThanOrEqual(2);
    await loop.stop();
  });

  it('queues each item at entry.speed, so a changed speed on a queued entry plays at the new speed (point 12)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await runner.start();
    await runner.update([A, mod(B, { speed: 0.25 }), C]);
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next').slice(-2).map((c) => c['speed'])).toEqual([0.25, 1]);
    expect(mock.commands.slice(-3)[0]).toMatchObject({ cmd: 'clear_queue' });
    await runner.stop();
  });

  it('sends a queued entry\'s audio as the list has it when the entry starts, so an edit of its audio is heard (ADR-0018 with #95)', async () => {
    const runner = new PlaylistRunner(link(), [A, mod(B, { audio: false }), C], { pollMs: 0 });
    await runner.start();
    const before = mock.commands.length;
    await runner.update([A, B, mod(C, { audio: false })]); // audio only: nothing queued changes, so Strom's queue is left as it is
    expect(mock.commands.length).toBe(before);
    await until(() => runner.status().state === 'finished');
    await until(() => mock.audioCommands.length === 4);
    expect(mock.audioCommands.map((c) => c['on'])).toEqual([true, true, false, true]); // the last is the reset at the end (#200)
  });

  it('sends the audio once per entry and pass: a looping entry gets it again in each new pass', async () => {
    const loop = new PlaylistRunner(link(), [mod(A, { outT: sec(T0 + 1), audio: false })], { pollMs: 20, endAction: 'loop' });
    await loop.start();
    await until(() => (loop.status().round ?? 0) >= 2);
    await loop.stop();
    const passes = loop.status().round + 1;
    await until(() => mock.audioCommands.length >= 3);
    expect(mock.audioCommands.length).toBeLessThanOrEqual(passes + 1); // never twice for one pass, though the poll sees each start too
    await until(() => mock.audioCommands.at(-1)?.['on'] === true); // the reset when the run stopped (#200)
    expect(mock.audioCommands.slice(0, -1).every((c) => c['on'] === false)).toBe(true);
  });

  it('does not clear the queue when a save changes nothing that is queued', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await runner.start();
    const before = mock.commands.length;
    await runner.update([A, B, C, mod(D, { enabled: false })]);
    expect(mock.commands.length).toBe(before);
    await runner.stop();
  });

  it('adds secondsAfter to whichever enabled entry is last when it is queued', async () => {
    const runner = new PlaylistRunner(link(), [A, B], { pollMs: 0, secondsAfter: 2 });
    await runner.start();
    expect(mock.commands.find((c) => c['cmd'] === 'cue_next')).toMatchObject({ out: { t: sec(T0 + 10 + 4 + 2) } });
    await runner.update([A, mod(B, { enabled: false }), C]);
    expect(queuedAfterClear()).toEqual(['0:c']);
    expect(mock.commands.filter((c) => c['cmd'] === 'cue_next').at(-1)).toMatchObject({ out: { t: sec(T0 + 20 + 4 + 2) } });
    await runner.stop();
  });

  it('with auto-play off, a save while held changes what next plays, from the saved list (point 13)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0, autoPlay: false });
    await runner.start();
    await until(() => runner.status().state === 'held');
    const before = mock.commands.length;
    await runner.update([A, C, B]);
    expect(mock.commands.length).toBe(before); // nothing is queued while held, so nothing is cleared
    await runner.next();
    expect(mock.commands.find((c, n) => n >= before && c['cmd'] === 'cue')).toMatchObject({ client_ref: expect.stringMatching(/-0-e-c$/) });
    expect(runner.status()).toMatchObject({ entryId: 'e-c', index: 1 });
    await until(() => runner.status().state === 'held');
    await runner.update([A, C, mod(B, { enabled: false })]);
    await runner.next(); // nothing enabled after C: the playlist ends
    expect(runner.status().state).toBe('finished');
  });

  it('reports entryId and index, counts enabled entries, and leaves disabled ones out of what is left (point 14)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0, autoPlay: false });
    await runner.start();
    await until(() => runner.status().state === 'held');
    const full = (await runner.playhead())!;
    expect(full.playlistRemainingMs).toBe(8000); // B and C, 4 s each
    await runner.update([B, A, mod(C, { enabled: false })]);
    expect(runner.status()).toMatchObject({ entryId: 'e-a', index: 1, total: 2 });
    expect((await runner.playhead())!.playlistRemainingMs).toBe(0); // nothing enabled after A
    await runner.update([A, mod(B, { enabled: false }), C]);
    expect((await runner.playhead())!.playlistRemainingMs).toBe(4000);
    await runner.stop();
  });

  it('a new run starts from the saved list with no passed marks (point 15)', async () => {
    const first = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await first.start();
    await first.update([C, A, B]); // C is above A: passed in this run
    await first.stop();
    mock.happened.length = 0;
    const second = new PlaylistRunner(link(), [C, A, B], { pollMs: 0 });
    await second.start();
    await until(() => second.status().state === 'finished');
    expect(started()).toEqual(['0:c', '0:a', '0:b']);
  });

  it('the last of two saves at once wins, and they are sent one after the other (point 16)', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C, D], { pollMs: 0 });
    await runner.start();
    const first = runner.update([A, D, C, B]);
    const second = runner.update([A, C, B, D]);
    await Promise.all([first, second]);
    expect(queuedAfterClear()).toEqual(['0:c', '0:b']);
    expect(mock.waiting(GROUP)).toBe(2);
    expect(runner.status()).toMatchObject({ entryId: 'e-a', index: 0, queued: 2 });
    // Each rebuild is whole: a clear is never between another's queue commands, and the second one has the saved list as it is by then.
    const cmds = mock.commands.map((c) => c['cmd']).join(' ');
    expect(cmds).toMatch(/^cue play cue_next cue_next( clear_queue cue_next cue_next)+$/);
    await runner.stop();
  });

  it('takes a save while paused, and a save after the run is over changes nothing in Strom', async () => {
    const runner = new PlaylistRunner(link(), [A, B, C], { pollMs: 0 });
    await runner.start();
    await runner.pause();
    await runner.update([A, C, B]);
    expect(queuedAfterClear()).toEqual(['0:c', '0:b']);
    await runner.stop();
    const before = mock.commands.length;
    await runner.update([A]);
    expect(mock.commands.length).toBe(before);
  });
});

// ---- the playlist's end action changes while it runs (#138, ADR-0016) ----

describe('a running playlist takes a change of "At clip end"', () => {
  beforeEach(() => setup({ timeScale: 0.15 }));

  const names = () => mock.commands.map((c) => c['cmd']);
  const cues = () => mock.commands.filter((c) => c['cmd'] === 'cue');
  const plays = () => mock.commands.filter((c) => c['cmd'] === 'play');
  const cueEnd = async () => ((await strom.request(`/api/replay/f1/${GROUP}/state`)).body as { motion: { cue: { end_action: string } } }).motion.cue.end_action;

  it('first entry playing, freeze to loop: the next pass is queued behind the last queued entry; the playing entry is not cued again or played again', async () => {
    const runner = new PlaylistRunner(link(), [A, B], { pollMs: 0 });
    await runner.start();
    await runner.update([A, B], { endAction: 'loop' });
    expect(cues()).toHaveLength(1);
    expect(plays()).toHaveLength(1); // the playing entry is not the last: its cue stays freeze, nothing to send
    expect(queuedAfterClear()).toEqual(['0:b', '1:a']);
    await runner.stop();
  });

  it('first entry playing, loop to freeze: the queued entry of the next pass is cleared', async () => {
    const runner = new PlaylistRunner(link(), [A, B], { pollMs: 0, endAction: 'loop' });
    await runner.start();
    await runner.update([A, B], { endAction: 'freeze' });
    expect(cues()).toHaveLength(1);
    expect(plays()).toHaveLength(1);
    expect(queuedAfterClear()).toEqual(['0:b']);
    await runner.stop();
  });

  it('first entry playing, to live: nothing is sent to the playing entry, and the last entry is queued with live', async () => {
    const runner = new PlaylistRunner(link(), [A, B], { pollMs: 0 });
    await runner.start();
    await runner.update([A, B], { endAction: 'live' });
    expect(cues()).toHaveLength(1);
    expect(plays()).toHaveLength(1);
    expect(names()).toEqual(['cue', 'play', 'cue_next', 'clear_queue', 'cue_next']);
    expect(mock.commands.at(-1)).toMatchObject({ cmd: 'cue_next', end_action: 'live' });
    await runner.stop();
  });

  it('last entry playing, live to freeze: a play with the new end action, the speed Strom reports and the entry\'s client_ref; no cue', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0, endAction: 'live' });
    await runner.start();
    const ref = mock.commands[0]!['client_ref'];
    expect(mock.commands[0]).toMatchObject({ end_action: 'live' });
    await strom.request(`/api/replay/f1/${GROUP}/command`, { method: 'POST', json: { cmd: 'play', speed: 0.5 } }); // the fader moved the speed (ADR-0015)
    const before = mock.commands.length;
    await runner.update([A], { endAction: 'freeze' });
    expect(mock.commands.slice(before)).toEqual([{ cmd: 'play', speed: 0.5, end_action: 'freeze', client_ref: ref }]);
    expect(cues()).toHaveLength(1);
    expect(await cueEnd()).toBe('freeze');
    await until(() => runner.status().state === 'finished');
    expect(names()).not.toContain('live'); // the end is as the cue says: nothing sends live
    expect(mock.commands.every((c) => !('until' in c))).toBe(true);
  });

  it('last entry playing, freeze to live: a play with live, and the end sends no second live', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0 });
    await runner.start();
    const ref = mock.commands[0]!['client_ref'];
    await runner.update([A], { endAction: 'live' });
    expect(mock.commands.at(-1)).toEqual({ cmd: 'play', speed: 1, end_action: 'live', client_ref: ref });
    expect(cues()).toHaveLength(1);
    expect(await cueEnd()).toBe('live');
    await until(() => runner.status().state === 'finished');
    expect(names().filter((c) => c === 'live')).toHaveLength(0); // the cue went live by itself in Strom; finishAtEnd saw it as live already
  });

  it('last entry playing, loop to freeze: no play (its cue was freeze), the queued next pass is cleared; then freeze to live sends the play', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0, endAction: 'loop' });
    await runner.start();
    expect(names()).toEqual(['cue', 'play', 'cue_next', 'cue_next']); // the next passes are queued
    await runner.update([A], { endAction: 'freeze' });
    expect(plays()).toHaveLength(1);
    expect(names().at(-1)).toBe('clear_queue');
    await runner.update([A], { endAction: 'live' });
    expect(plays()).toHaveLength(2);
    expect(plays()[1]).toMatchObject({ end_action: 'live' });
    expect(cues()).toHaveLength(1);
    await runner.stop();
  });

  it('last entry playing, freeze to loop: a play when its cue was live, and the first entry of the next pass is queued', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0, endAction: 'live' });
    await runner.start();
    await runner.update([A], { endAction: 'loop' });
    expect(plays()[1]).toMatchObject({ cmd: 'play', end_action: 'freeze' });
    expect(cues()).toHaveLength(1);
    expect(queuedAfterClear()).toEqual(['1:a', '2:a']);
    await runner.stop();
  });

  it('the same value again sends nothing', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0, endAction: 'live' });
    await runner.start();
    const before = mock.commands.length;
    await runner.update([A], { endAction: 'live' });
    await runner.update([A]);
    expect(mock.commands.length).toBe(before);
    await runner.stop();
  });

  it('paused: nothing is sent, and the play of resume carries the new end action', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0 });
    await runner.start();
    const ref = mock.commands[0]!['client_ref'];
    await runner.pause();
    const before = mock.commands.length;
    await runner.update([A], { endAction: 'live' });
    expect(mock.commands.slice(before).filter((c) => c['cmd'] === 'play' || c['cmd'] === 'cue')).toEqual([]);
    await runner.resume();
    expect(mock.commands.at(-1)).toEqual({ cmd: 'play', speed: 1, end_action: 'live', client_ref: ref });
    expect(cues()).toHaveLength(1);
    await until(() => runner.status().state === 'finished');
    expect(names()).not.toContain('live');
  });

  it('paused with an unchanged end: resume sends a plain play, as before', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0 });
    await runner.start();
    await runner.pause();
    await runner.update([A], { endAction: 'loop' }); // the last entry holds with loop and with freeze alike
    await runner.resume();
    expect(mock.commands.filter((c) => c['cmd'] === 'play').at(-1)).toEqual({ cmd: 'play', speed: 1 });
    await runner.stop();
  });

  it('held (auto-play off): nothing is sent, and next reads the current value', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0, autoPlay: false });
    await runner.start();
    await until(() => runner.status().state === 'held');
    const before = mock.commands.length;
    await runner.update([A], { endAction: 'live' });
    expect(mock.commands.length).toBe(before);
    await runner.next();
    expect(mock.commands.slice(before)).toEqual([{ cmd: 'live' }]);
    expect(runner.status().state).toBe('finished');
  });

  it('is not an error when the run is over', async () => {
    const runner = new PlaylistRunner(link(), [A], { pollMs: 0 });
    await runner.start();
    await runner.stop();
    const before = mock.commands.length;
    await runner.update([A], { endAction: 'live' });
    expect(mock.commands.length).toBe(before);
  });
});

describe('back to all channels when the run is over or the operator goes live (#200, ADR-0022 decision 4)', () => {
  beforeEach(() => setup());

  const partial = (over: Partial<RunnerItem> = {}): RunnerItem => ({ ...items[0]!, audioChannels: [1], ...over });
  const resets = () => mock.audioCommands.filter((c) => c['on'] === true && !('audio_tracks' in c));

  it('sends audio on with no list when Strom says live while a partial selection is held', async () => {
    const runner = new PlaylistRunner(link(), [partial()], { pollMs: 0 });
    await runner.start();
    expect(mock.audioCommands).toEqual([{ cmd: 'audio', on: true, audio_tracks: [1] }]);
    await link().live(); // the operator's Back to live, which the runner only sees as Strom's event
    await until(() => runner.status().state === 'stopped');
    await until(() => mock.audioCommands.length === 2);
    expect(mock.audioCommands[1]).toEqual({ cmd: 'audio', on: true });
    await runner.stop();
    expect(mock.audioCommands).toHaveLength(2); // once
  });

  it('resets after a silent entry and on a live event while paused or held, and the run goes on', async () => {
    const runner = new PlaylistRunner(link(), [partial({ audio: false, audioChannels: [] })], { pollMs: 0, autoPlay: false });
    await runner.start();
    await runner.pause();
    await link().live();
    await until(() => resets().length === 1);
    expect(runner.status().state).toBe('paused');
    await runner.stop();
    expect(resets()).toHaveLength(1);
  });

  it('resets on stop, on release and when the run finishes', async () => {
    for (const end of ['stop', 'release'] as const) {
      mock.audioCommands.length = 0;
      const runner = new PlaylistRunner(link(), [partial()], { pollMs: 0 });
      await runner.start();
      await runner[end]();
      await until(() => resets().length === 1);
    }
    mock.audioCommands.length = 0;
    const runner = new PlaylistRunner(link(), [partial({ ...items[2]! , audioChannels: [0] })], { pollMs: 0 });
    await runner.start();
    await until(() => runner.status().state === 'finished');
    await until(() => resets().length === 1);
  });

  it('resets when the run ends with a live end action', async () => {
    const runner = new PlaylistRunner(link(), [{ ...items[2]!, audioChannels: [0] }], { pollMs: 0, autoPlay: false, endAction: 'live' });
    await runner.start();
    await heldAt(runner, 0);
    await runner.next();
    expect(runner.status().state).toBe('finished');
    await until(() => resets().length === 1);
  });

  it('sends nothing extra when the run never sent a partial selection, or sent all channels', async () => {
    const all = new PlaylistRunner(link(), [{ ...items[2]!, audioChannels: [0], allChannels: true }], { pollMs: 0 });
    await all.start();
    await until(() => all.status().state === 'finished');
    const plain = new PlaylistRunner(link(), [items[0]!], { pollMs: 0 });
    await plain.start();
    await link().live();
    await until(() => plain.status().state === 'stopped');
    expect(mock.audioCommands).toEqual([{ cmd: 'audio', on: true, audio_tracks: [0] }, { cmd: 'audio', on: true }]);
  });

  it('does not reset after a partial entry once a later entry has sent all channels', async () => {
    const runner = new PlaylistRunner(link(), [{ ...items[2]!, audioChannels: [0] }, { ...items[0]! }], { pollMs: 0, autoPlay: false });
    await runner.start();
    await heldAt(runner, 0);
    await runner.next();
    await runner.stop();
    expect(mock.audioCommands.map((c) => c['audio_tracks'])).toEqual([[0], undefined]);
  });

  it('logs a refused reset and does not fail the run', async () => {
    const warnings: string[] = [];
    const wrapped = Object.assign(Object.create(link()), { setAudio: (on: boolean, ch?: number[]) => (ch ? Promise.resolve() : Promise.reject(new Error('refused'))) });
    const runner = new PlaylistRunner(wrapped as ReplayLink, [partial()], { pollMs: 0, warn: (m) => warnings.push(m) });
    await runner.start();
    await runner.stop();
    await until(() => warnings.length === 1);
    expect(runner.status().state).toBe('stopped');
  });
});
