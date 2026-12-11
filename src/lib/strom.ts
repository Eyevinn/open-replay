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
export const replayAudioCommand = (on: boolean): Record<string, unknown> => ({ cmd: 'audio', on });

/** Turn the audio of a replay flow's group on or off. Answers Strom's reply; the caller decides what a refusal means. */
export function setReplayAudio(strom: StromClient, flowId: string, group: string, on: boolean): Promise<StromReply> {
  return strom.request(`/api/replay/${flowId}/${encodeURIComponent(group)}/command`, { method: 'POST', json: replayAudioCommand(on) });
}
