import type { DocumentScope } from 'nano';
import type { Db, GpuHourDoc } from '../db/index.js';

/** The standard these surfaces follow, and who reports. */
export const GPU_STANDARD = 'osc-gpu-usage/v1' as const;
export const GPU_SERVICE = 'eyevinn-open-replay';
export const UNATTRIBUTED = 'unattributed';

const HOUR_MS = 3_600_000;
/** Buckets read per CouchDB request. CouchDB's own default is 25, which would silently cut the list. */
const PAGE = 500;

export interface GpuSettings {
  /** Metering is on only when this is set. */
  gpuPool: string | undefined;
  gpuClass: string;
}

/** What #71 adds on top of the stored buckets: the current hour's live seconds per resource, and how many workloads run now. */
export interface GpuExtra {
  liveSeconds?: ReadonlyMap<string, number>;
  active?: number;
}

export interface GpuHourRow {
  hour: string;
  tenantId: string;
  resource: string;
  gpuPool: string;
  gpuClass: string;
  seconds: number;
}

/** The start of the UTC hour that `ms` falls in. */
export function hourStart(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

/** Parses an ISO 8601 instant with a date, a time and (optionally) an offset; undefined when malformed. */
export function parseInstant(v: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(v)) return undefined;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? undefined : ms;
}

/** Every stored bucket, all pages. Equality selector only; the hour is filtered by the caller. */
export async function readBuckets(db: Db): Promise<GpuHourDoc[]> {
  const docs = db.docs as unknown as DocumentScope<GpuHourDoc>;
  const out = new Map<string, GpuHourDoc>();
  let bookmark: string | undefined;
  for (;;) {
    const page = await docs.find({ selector: { type: 'gpu-hour' }, limit: PAGE, ...(bookmark ? { bookmark } : {}) });
    const before = out.size;
    for (const d of page.docs) out.set(d._id, d);
    // A short page is the last. A page that added nothing (a store that ignores the bookmark) ends it too.
    if (page.docs.length < PAGE || !page.bookmark || out.size === before) break;
    bookmark = page.bookmark;
  }
  return [...out.values()].filter((d) => d.type === 'gpu-hour' && parseInstant(d.hour) !== undefined && typeof d.resource === 'string');
}

/**
 * The usage response: closed hours only (`hour + 1h <= settledThrough`), after `since` when given.
 * `settledCap`: the meter's own horizon (the hour of its last complete look); an hour it has not finished is not reported even when it has ended.
 */
export function buildUsage(buckets: readonly GpuHourDoc[], now: number, since?: number, settledCap?: number) {
  const settled = settledCap === undefined ? hourStart(now) : Math.min(hourStart(now), settledCap);
  const hours: GpuHourRow[] = buckets
    .filter((b) => {
      const h = parseInstant(b.hour)!;
      return h + HOUR_MS <= settled && (since === undefined || h > since);
    })
    .map((b) => ({ hour: new Date(parseInstant(b.hour)!).toISOString(), tenantId: UNATTRIBUTED, resource: b.resource, gpuPool: b.gpuPool, gpuClass: b.gpuClass, seconds: b.seconds }))
    .sort((a, b) => a.hour.localeCompare(b.hour) || a.resource.localeCompare(b.resource));
  return { standard: GPU_STANDARD, service: GPU_SERVICE, basis: 'allocation' as const, generatedAt: new Date(now).toISOString(), settledThrough: new Date(settled).toISOString(), hours };
}

export function emptyUsage(now: number) {
  return buildUsage([], now);
}

const escapeLabel = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');

const HEADERS = [
  '# HELP osc_gpu_seconds_total Shared GPU time consumed, in seconds.',
  '# TYPE osc_gpu_seconds_total counter',
];
const ACTIVE_HEADERS = [
  '# HELP osc_gpu_active Number of GPU-consuming workloads running right now.',
  '# TYPE osc_gpu_active gauge',
];

/**
 * The Prometheus text: the two families, headers always. Metering off (`settings.gpuPool` unset): no samples.
 * Seconds are the stored buckets summed per (resource, pool, class), plus `extra.liveSeconds` (the current hour) for a resource.
 */
export function buildMetrics(buckets: readonly GpuHourDoc[], settings: GpuSettings, extra: GpuExtra = {}): string {
  const lines = [...HEADERS];
  const pool = settings.gpuPool;
  if (pool !== undefined) {
    const totals = new Map<string, { resource: string; gpuPool: string; gpuClass: string; seconds: number }>();
    const add = (resource: string, gpuPool: string, gpuClass: string, seconds: number) => {
      const key = JSON.stringify([resource, gpuPool, gpuClass]);
      const cur = totals.get(key);
      if (cur) cur.seconds += seconds;
      else totals.set(key, { resource, gpuPool, gpuClass, seconds });
    };
    for (const b of buckets) add(b.resource, b.gpuPool, b.gpuClass, b.seconds);
    for (const [resource, seconds] of extra.liveSeconds ?? []) add(resource, pool, settings.gpuClass, seconds);
    const rows = [...totals.values()].sort((a, b) => a.resource.localeCompare(b.resource) || a.gpuPool.localeCompare(b.gpuPool) || a.gpuClass.localeCompare(b.gpuClass));
    for (const t of rows) {
      lines.push(`osc_gpu_seconds_total{tenant="${UNATTRIBUTED}",resource="${escapeLabel(t.resource)}",gpu_pool="${escapeLabel(t.gpuPool)}",gpu_class="${escapeLabel(t.gpuClass)}"} ${t.seconds}`);
    }
  }
  lines.push(...ACTIVE_HEADERS);
  if (pool !== undefined) lines.push(`osc_gpu_active{tenant="${UNATTRIBUTED}",gpu_pool="${escapeLabel(pool)}"} ${extra.active ?? 0}`);
  return lines.join('\n') + '\n';
}
