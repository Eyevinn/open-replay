export interface StromOptions {
  url: string;
  /** Sent as a Bearer token when set. */
  key: string | undefined;
}

export interface StromReply {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

export interface StromBytes {
  ok: boolean;
  status: number;
  contentType: string;
  bytes: Buffer;
}

/** A call to Strom, or work that depends on one, ran out of time. */
export class StromTimeoutError extends Error {}

/** The Strom flow engine's REST API, with the key added. */
export class StromClient {
  constructor(private readonly opts: StromOptions) {}

  get url(): string {
    return this.opts.url;
  }

  /** Headers that authenticate a request to Strom. Used by the proxy as well. */
  get authHeaders(): Record<string, string> {
    return this.opts.key ? { authorization: `Bearer ${this.opts.key}` } : {};
  }

  /**
   * One call to Strom. `timeoutMs` bounds the whole call (headers and body): without it a call waits as long as Strom does, which is how a
   * Take once hung for ever. A call that runs out of time throws an error that says so.
   */
  async request(path: string, init: { method?: string; json?: unknown; timeoutMs?: number } = {}): Promise<StromReply> {
    try {
      return await this.send(path, init);
    } catch (err) {
      if (init.timeoutMs !== undefined && err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new StromTimeoutError(`Strom did not answer ${init.method ?? 'GET'} ${path} within ${Math.round(init.timeoutMs / 1000)} s.`);
      }
      throw err;
    }
  }

  /**
   * A GET whose answer is bytes (a JPEG still), read as they are: `request` reads text and parses JSON, which would corrupt an image.
   * Same key and timeout rule as `request`. An error answer carries its JSON body in `bytes`.
   */
  async requestBytes(path: string, init: { timeoutMs?: number } = {}): Promise<StromBytes> {
    try {
      const res = await fetch(`${this.opts.url}${path}`, {
        ...(init.timeoutMs !== undefined ? { signal: AbortSignal.timeout(init.timeoutMs) } : {}),
        headers: this.authHeaders,
      });
      const bytes = Buffer.from(await res.arrayBuffer());
      return { ok: res.ok, status: res.status, contentType: res.headers.get('content-type') ?? '', bytes };
    } catch (err) {
      if (init.timeoutMs !== undefined && err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new StromTimeoutError(`Strom did not answer GET ${path} within ${Math.round(init.timeoutMs / 1000)} s.`);
      }
      throw err;
    }
  }

  private async send(path: string, init: { method?: string; json?: unknown; timeoutMs?: number }): Promise<StromReply> {
    const res = await fetch(`${this.opts.url}${path}`, {
      ...(init.timeoutMs !== undefined ? { signal: AbortSignal.timeout(init.timeoutMs) } : {}),
      method: init.method ?? 'GET',
      headers: { ...this.authHeaders, ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { raw: text.slice(0, 200) };
    }
    return { ok: res.ok, status: res.status, body };
  }
}

/**
 * The replay command that turns a clip player's audio on or off (ADR-0018). NOT final: the Strom side is being built, so
 * this one line is where the JSON is decided.
 */
export const replayAudioCommand = (on: boolean, channels?: number[]): Record<string, unknown> => ({ cmd: 'audio', on, ...(channels ? { audio_tracks: channels } : {}) });

/** Turn the audio of a replay flow's group on or off. Answers Strom's reply; the caller decides what a refusal means. */
export function setReplayAudio(strom: StromClient, flowId: string, group: string, on: boolean, channels?: number[]): Promise<StromReply> {
  return strom.request(`/api/replay/${flowId}/${encodeURIComponent(group)}/command`, { method: 'POST', json: replayAudioCommand(on, channels) });
}

/** The properties of `builtin.strip_switcher` that a replay flow is built with (ADR-0019, ADR-0018): two buses, two strip sets, audio. */
export const SWITCHER_PROPERTIES = ['buses', 'strip_sets', 'audio'] as const;

/** Strom is too old for the replay flow: it does not have what the switcher needs. Answered as a 409; nothing was created. */
export class StromTooOldError extends Error {}

/**
 * Checks that Strom's `builtin.strip_switcher` has the properties a replay flow is built with, before anything is created.
 * Reads `GET /api/blocks/{id}`, which answers `{ block: { exposed_properties: [{ name }] } }` for built-in blocks too.
 * Throws `StromTooOldError` when the block is unknown or lacks a property (the message names them and says to update Strom),
 * and a plain error when the definition cannot be read (Strom unreachable, a timeout or any other status): never a silent pass.
 */
export async function requireSwitcherDefinition(strom: StromClient, timeoutMs: number): Promise<void> {
  const need = SWITCHER_PROPERTIES.join(', ');
  let res: StromReply;
  try {
    res = await strom.request('/api/blocks/builtin.strip_switcher', { timeoutMs });
  } catch (err) {
    throw new Error(`Could not check what this Strom can do (reading the strip switcher definition failed: ${err instanceof Error ? err.message : String(err)}). Nothing was started.`);
  }
  if (res.status === 404) throw new StromTooOldError(`This Strom cannot run a replay yet: it has no builtin.strip_switcher block. Update Strom to a build with the two-bus strip switcher (${need}). Nothing was started.`);
  if (!res.ok) throw new Error(`Could not check what this Strom can do: reading the strip switcher definition answered ${res.status}. Nothing was started.`);
  const block = (res.body['block'] ?? res.body) as { exposed_properties?: unknown };
  const listed = Array.isArray(block.exposed_properties) ? block.exposed_properties : null;
  if (!listed) throw new Error('Could not check what this Strom can do: its strip switcher definition lists no properties. Nothing was started.');
  const have = new Set(listed.map((p) => (p as { name?: unknown } | null)?.name));
  const missing = SWITCHER_PROPERTIES.filter((p) => !have.has(p));
  if (missing.length > 0) throw new StromTooOldError(`This Strom cannot run a replay yet: its strip switcher has no ${missing.join(', ')} ${missing.length > 1 ? 'properties' : 'property'}. Update Strom to a build with the two-bus strip switcher (${need}). Nothing was started.`);
}

/**
 * Whether the strip switcher carries each audio track on its own (its `audio_out_tracks` property, Eyevinn/strom#1674). The player's side
 * ships on its own (the replay API's `features`), so a Strom can have that and not this. An error answer is false.
 */
export async function switcherHasAudioTracks(strom: StromClient, timeoutMs: number): Promise<boolean> {
  const res = await strom.request('/api/blocks/builtin.strip_switcher', { timeoutMs });
  const block = (res.body['block'] ?? res.body) as { exposed_properties?: unknown };
  return res.ok && Array.isArray(block.exposed_properties) && block.exposed_properties.some((p) => (p as { name?: unknown } | null)?.name === 'audio_out_tracks');
}

/**
 * Whether Strom's `builtin.media_player` has a property. Reads `GET /api/blocks/builtin.media_player` the way
 * `requireSwitcherDefinition` reads the switcher. A 404 or a definition without the property is an older Strom: false. A definition
 * that cannot be read (Strom unreachable, a timeout, any other status, no property list) throws a plain error: never a silent pass.
 */
async function mediaPlayerHas(strom: StromClient, property: string, timeoutMs: number): Promise<boolean> {
  let res: StromReply;
  try {
    res = await strom.request('/api/blocks/builtin.media_player', { timeoutMs });
  } catch (err) {
    throw new Error(`Could not check what this Strom can do (reading the media player definition failed: ${err instanceof Error ? err.message : String(err)}). Nothing was started.`);
  }
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`Could not check what this Strom can do: reading the media player definition answered ${res.status}. Nothing was started.`);
  const block = (res.body['block'] ?? res.body) as { exposed_properties?: unknown };
  const listed = Array.isArray(block.exposed_properties) ? block.exposed_properties : null;
  if (!listed) throw new Error('Could not check what this Strom can do: its media player definition lists no properties. Nothing was started.');
  return listed.some((p) => (p as { name?: unknown } | null)?.name === property);
}

/** Whether the media player can render a list of clips in one offline player (its `clips` property, #182). Without it the caller keeps the real-time export. */
export function mediaPlayerHasClips(strom: StromClient, timeoutMs: number): Promise<boolean> {
  return mediaPlayerHas(strom, 'clips', timeoutMs);
}

/**
 * Whether the media player can end its stream when its playlist has played (its `eos_at_end` property, #273, Eyevinn/strom#1651).
 * Without it a playlist player never sends end of stream, and an import would not finish.
 */
export function mediaPlayerHasEosAtEnd(strom: StromClient, timeoutMs: number): Promise<boolean> {
  return mediaPlayerHas(strom, 'eos_at_end', timeoutMs);
}

/**
 * Whether Strom's `builtin.recorder` can write a compact MP4 (its `compact_mp4` property, #247): no reserved `moov` space, for a recording
 * that ends with an end of stream. Read as `mediaPlayerHasClips` reads the media player: a 404 or a definition without `compact_mp4` is
 * false, and a definition that cannot be read (Strom unreachable, a timeout, any other status, no property list) throws a plain error.
 */
export async function recorderHasCompactMp4(strom: StromClient, timeoutMs: number): Promise<boolean> {
  let res: StromReply;
  try {
    res = await strom.request('/api/blocks/builtin.recorder', { timeoutMs });
  } catch (err) {
    throw new Error(`Could not check what this Strom can do (reading the recorder definition failed: ${err instanceof Error ? err.message : String(err)}). Nothing was started.`);
  }
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`Could not check what this Strom can do: reading the recorder definition answered ${res.status}. Nothing was started.`);
  const block = (res.body['block'] ?? res.body) as { exposed_properties?: unknown };
  const listed = Array.isArray(block.exposed_properties) ? block.exposed_properties : null;
  if (!listed) throw new Error('Could not check what this Strom can do: its recorder definition lists no properties. Nothing was started.');
  return listed.some((p) => (p as { name?: unknown } | null)?.name === 'compact_mp4');
}
