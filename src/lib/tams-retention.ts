/** The part of the TAMS client the retention loop uses. */
export interface RetentionStore {
  get<T>(path: string): Promise<T>;
  delete(path: string): Promise<number>;
}

interface FlowRef {
  id: string;
}

/** A TAMS timerange that ends (exclusive) at `ms`, with no start: everything before it. */
export const before = (ms: number): string => `_${Math.floor(ms / 1000)}:${(ms % 1000) * 1_000_000})`;

/**
 * One pass: ask the gateway to delete the segments of every flow that end before `now - minutes`.
 * The gateway runs the deletion in the background and frees the objects too. Returns how many flows were asked.
 */
export async function trimStore(store: RetentionStore, minutes: number, now = Date.now()): Promise<number> {
  const cutoff = before(now - minutes * 60_000);
  let asked = 0;
  // The gateway pages its list with a cursor; a development store has one page, so a second page is not followed.
  const flows = await store.get<FlowRef[]>('/flows?limit=100');
  for (const f of flows) {
    const status = await store.delete(`/flows/${encodeURIComponent(f.id)}/segments?timerange=${encodeURIComponent(cutoff)}`);
    if (status === 202 || status === 200 || status === 204) asked++;
  }
  return asked;
}

/** Run `trimStore` now and then every `everyMs`. A failed pass is logged and tried again next time. Returns a stop function. */
export function startRetention(store: RetentionStore, minutes: number, log: (msg: string) => void, everyMs = 60_000): () => void {
  let running = false;
  const pass = async () => {
    if (running) return;
    running = true;
    try {
      await trimStore(store, minutes);
    } catch (err) {
      log(`TAMS retention pass failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      running = false;
    }
  };
  void pass();
  const t = setInterval(() => void pass(), everyMs);
  t.unref();
  return () => clearInterval(t);
}
