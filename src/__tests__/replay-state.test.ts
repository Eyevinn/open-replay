import { afterEach, describe, expect, it } from 'vitest';
import { applyChanges, applyEvent, diff, emptyRaw, modeOf, NO_MODE, throttleMode, view, type Mode, type Raw } from '../lib/replay-state.js';
import { StromEvents } from '../lib/strom-events.js';
import { StromClient } from '../lib/strom.js';
import { MockStrom } from './mock-strom.js';

// One camera per group (N = 1): inputs 0 (camera a), 1 (camera b), 2 (clip a), 3 (clip b).
const running = (over: Partial<Raw> = {}): Raw => ({ ...emptyRaw('a'), running: true, flowId: 'f1', cameras: 1, program: 0, preview: 1, stripSet: 0, ...over });
const change = (element: string, property: string, value: unknown, flow = 'f1') => ({ type: 'PropertyChanged', data: { flow_id: flow, element_id: element, property_name: property, value } });

describe('view: the raw state as the two screens', () => {
  it('maps the buses to the screens of the group that holds each role, as group-local inputs', () => {
    const v = view(running(), 'prv', null);
    expect(v).toMatchObject({ running: true, onAir: 'a', activeScreen: 'prv', stripSet: 0 });
    expect(v.screens.pgm).toMatchObject({ side: 'a', input: 0 });
    expect(v.screens.prv).toMatchObject({ side: 'b', input: 0 });
  });
  it('follows a Take: the group on air moves to PGM, with its mode', () => {
    const live: Mode = { state: 'live', speed: 1, behindLiveMs: 1500 };
    const raw = running({ program: 1, preview: 0, onAir: 'b', modes: { a: NO_MODE, b: live } });
    const v = view(raw, 'pgm', null);
    expect(v.screens.pgm).toEqual({ side: 'b', input: 0, mode: live, clip: null, setSpeed: 1, playlist: null });
    expect(v.screens.prv).toMatchObject({ side: 'a', input: 0, mode: NO_MODE });
  });
  it('has each group\'s run on the screen that group is on, as one leaf that moves with a Take', () => {
    const run = { playlistId: 'p1', state: 'running' as const, entryId: 'e1', index: 0, total: 2 };
    const at = (raw: Raw) => view(raw, 'prv', run, undefined, null, 'freeze', undefined, { a: run, b: null });
    const before = at(running());
    expect([before.screens.pgm.playlist, before.screens.prv.playlist]).toEqual([run, null]);
    const after = at(running({ program: 1, preview: 0, onAir: 'b' }));
    expect([after.screens.pgm.playlist, after.screens.prv.playlist]).toEqual([null, run]);
    const moved = diff(before, after).filter((c) => c.path.endsWith('.playlist'));
    expect(moved).toEqual([{ path: 'screens.pgm.playlist', value: null }, { path: 'screens.prv.playlist', value: run }]);
    expect(applyChanges(before, diff(before, after))).toEqual(after);
  });
  it('names the clip player as the input past the cameras, and has no input for one that is not in the screen\'s group', () => {
    expect(view(running({ program: 2 }), 'prv', null).screens.pgm.input).toBe(1);
    expect(view(running({ program: 3 }), 'prv', null).screens.pgm.input).toBeNull(); // b's clip on a screen of group a
    expect(view(emptyRaw(), 'prv', null).screens.pgm.input).toBeNull();
  });
});

describe('view: a screen on its clip player (#279)', () => {
  const paused: Mode = { state: 'paused', speed: 0, behindLiveMs: null };
  const raw = running({ program: 2, clipModes: { a: paused, b: NO_MODE }, clipCameras: { a: 0, b: null } });

  it('has the clip player\'s mode and clip; a screen on a camera has the cameras\' mode and no clip', () => {
    const v = view(raw, 'prv', null, undefined, null, 'freeze', { a: 'clip-1', b: 'clip-2' });
    expect(v.screens.pgm).toMatchObject({ mode: paused, clip: { id: 'clip-1', camera: 0 } });
    expect(v.screens.prv).toMatchObject({ mode: NO_MODE, clip: null });
  });
  it('sends the clip as one leaf, from none to one and back', () => {
    const off = view(running(), 'prv', null);
    const on = view(raw, 'prv', null);
    for (const [before, after] of [[off, on], [on, off]] as const) {
      const changes = diff(before, after);
      expect(changes).toContainEqual({ path: 'screens.pgm.clip', value: after.screens.pgm.clip });
      expect(applyChanges(before, changes)).toEqual(after);
    }
  });
});

describe('applyEvent: Strom\'s PropertyChanged', () => {
  it('reads a cut of program (selector) and preview (selector_prv) and the strip (strip_mixer)', () => {
    let raw = running();
    raw = applyEvent(raw, change('sw:selector_prv', 'active_input', 0));
    expect(raw.preview).toBe(0);
    raw = applyEvent(raw, change('sw:strip_mixer', 'strip_set', 1));
    expect(raw.stripSet).toBe(1);
    raw = applyEvent(raw, change('sw:selector', 'active_input', 1));
    expect(raw.program).toBe(1);
  });
  it('derives the group on air from the input on program, so a Take (program and preview swapped) moves it', () => {
    let raw = running();
    raw = applyEvent(raw, change('sw:selector', 'active_input', 1));
    raw = applyEvent(raw, change('sw:selector_prv', 'active_input', 0));
    expect(raw).toMatchObject({ onAir: 'b', program: 1, preview: 0 });
    expect(view(raw, 'prv', null).screens.pgm).toMatchObject({ side: 'b', input: 0 });
  });
  it('leaves everything else alone: other flows, other blocks and properties, other events, a value that is not a number', () => {
    const raw = running();
    expect(applyEvent(raw, change('sw:selector', 'active_input', 1, 'other'))).toBe(raw);
    expect(applyEvent(raw, change('other:selector', 'active_input', 1))).toBe(raw);
    expect(applyEvent(raw, change('sw:selector', 'something_else', 1))).toBe(raw);
    expect(applyEvent(raw, { type: 'FlowStarted', data: { flow_id: 'f1' } })).toBe(raw);
    expect(applyEvent(raw, change('sw:selector', 'active_input', 'x'))).toMatchObject({ program: null });
    expect(applyEvent(emptyRaw(), change('sw:selector', 'active_input', 1))).toEqual(emptyRaw());
  });
});

describe('modeOf: the state of Strom\'s replay socket', () => {
  it('is live, playing (at its speed) or paused, with the smooth time behind live', () => {
    expect(modeOf({ type: 'state', motion: { speed: 1, live: true }, on_air: { behind_live_ms: 1400, behind_live_estimate_ms: 1500.4 } })).toEqual({ state: 'live', speed: 1, behindLiveMs: 1500 });
    expect(modeOf({ motion: { speed: 0.25, live: false }, on_air: { behind_live_ms: 9000 } })).toEqual({ state: 'playing', speed: 0.25, behindLiveMs: 9000 });
    expect(modeOf({ motion: { speed: 0, live: false }, on_air: null })).toEqual({ state: 'paused', speed: 0, behindLiveMs: null });
  });
  it('is nothing until the group has media', () => {
    expect(modeOf({ type: 'state', motion: null, on_air: null })).toEqual(NO_MODE);
    expect(modeOf({})).toEqual(NO_MODE);
  });
});

describe('throttleMode: the mode at once, the time behind live once a second', () => {
  const live = (behind: number): Mode => ({ state: 'live', speed: 1, behindLiveMs: behind });
  it('sends a change of state or speed at once, with the time behind live as it is', () => {
    expect(throttleMode(live(1500), { state: 'paused', speed: 0, behindLiveMs: 1510 }, 1000, 1010)).toEqual({ mode: { state: 'paused', speed: 0, behindLiveMs: 1510 }, at: 1010 });
    expect(throttleMode(live(1500), { state: 'live', speed: 1.5, behindLiveMs: 1500 }, 1000, 1010).mode.speed).toBe(1.5);
  });
  it('holds a change of the time behind live alone until a second has passed', () => {
    const held = live(1500);
    expect(throttleMode(held, live(1600), 1000, 1999)).toEqual({ mode: held, at: 1000 });
    expect(throttleMode(held, live(1600), 1000, 2000)).toEqual({ mode: live(1600), at: 2000 });
  });
  it('keeps the very same mode (so nothing is sent) when nothing differs', () => {
    const held = live(1500);
    expect(throttleMode(held, live(1500), 0, 99_999).mode).toBe(held);
  });
});

describe('diff and applyChanges', () => {
  it('lists the leaves that changed, and a client that applies them has the new state', () => {
    const before = view(running(), 'prv', null);
    const after = view(running({ program: 1, preview: 0, onAir: 'b', stripSet: 1, modes: { a: NO_MODE, b: { state: 'live', speed: 1, behindLiveMs: 1500 } } }), 'pgm', { playlistId: 'p1', state: 'running', entryId: 'e1', index: 0, total: 2 });
    const changes = diff(before, after);
    expect(changes.map((c) => c.path)).toEqual(['onAir', 'activeScreen', 'stripSet', 'screens.pgm.side', 'screens.pgm.mode.state', 'screens.pgm.mode.speed', 'screens.pgm.mode.behindLiveMs', 'screens.prv.side', 'playlist']);
    expect(applyChanges(before, changes)).toEqual(after);
    expect(before.onAir).toBe('a'); // not modified
  });
  it('says nothing when nothing changed, and carries a null as a value', () => {
    const v = view(running(), 'prv', null);
    expect(diff(v, structuredClone(v))).toEqual([]);
    const cut = view(running({ program: 3 }), 'prv', null);
    expect(diff(v, cut)).toEqual([{ path: 'screens.pgm.input', value: null }]);
    expect(applyChanges(v, diff(v, cut))).toEqual(cut);
  });
  it('replaces the playlist as a whole, and clears it with null', () => {
    const none = view(running(), 'prv', null);
    const run = { playlistId: 'p1', state: 'running' as const, entryId: null, index: null, total: 3 };
    const withRun = view(running(), 'prv', run);
    expect(diff(none, withRun)).toEqual([{ path: 'playlist', value: run }]);
    expect(diff(withRun, none)).toEqual([{ path: 'playlist', value: null }]);
    expect(diff(withRun, view(running(), 'prv', { ...run, entryId: 'e2', index: 1 }))).toEqual([{ path: 'playlist', value: { ...run, entryId: 'e2', index: 1 } }]);
  });
});

describe('StromEvents: backoff and status', () => {
  let mock: MockStrom;
  afterEach(async () => { await mock?.close(); });
  const until = async (check: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out waiting');
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  it('waits longer after each failure to get back, up to the cap, and starts again once a connection opens', async () => {
    mock = new MockStrom();
    const url = await mock.listen();
    const events = new StromEvents(new StromClient({ url, key: undefined }), 40, 160);
    const status: boolean[] = [];
    const off = events.subscribe(() => undefined, (up) => status.push(up));
    await until(() => events.up);
    // Strom is away: each attempt that fails to open is refused, and the wait between attempts doubles (40, 80, 160, 160).
    mock.dropSockets();
    const attempts: number[] = [];
    const t0 = Date.now();
    const seen = () => {
      const n = mock.refused;
      while (attempts.length < n) attempts.push(Date.now() - t0);
    };
    const poll = setInterval(seen, 2);
    await until(() => mock.refused >= 5, 6000);
    clearInterval(poll);
    const gaps = attempts.slice(1).map((t, i) => t - attempts[i]!);
    // Each wait is at least what the backoff says (the first, 40, then 80, 160, 160), and the cap holds.
    expect(gaps[0]!).toBeGreaterThanOrEqual(70);
    expect(gaps[1]!).toBeGreaterThanOrEqual(140);
    expect(gaps[2]!).toBeGreaterThanOrEqual(140);
    expect(gaps[2]!).toBeLessThan(400);
    mock.restoreSockets();
    await until(() => events.up);
    expect(status.slice(0, 3)).toEqual([true, false, true]);
    // A connection that opened starts the backoff again at the first wait.
    const before = mock.eventAuth.length;
    const lostAt = Date.now();
    mock.dropEventSockets();
    await until(() => mock.eventAuth.length > before);
    expect(Date.now() - lostAt).toBeLessThan(150);
    off();
  });

  it('tells a listener that subscribes while the socket is open that it is up', async () => {
    mock = new MockStrom();
    const events = new StromEvents(new StromClient({ url: await mock.listen(), key: undefined }), 40);
    const first = events.subscribe(() => undefined);
    await until(() => events.up);
    const status: boolean[] = [];
    const second = events.subscribe(() => undefined, (up) => status.push(up));
    expect(status).toEqual([true]);
    first();
    second();
  });
});
