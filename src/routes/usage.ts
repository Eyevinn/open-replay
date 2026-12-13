import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { GpuMeter } from '../lib/gpu-meter.js';
import { buildMetrics, buildUsage, emptyUsage, parseInstant, readBuckets, type GpuSettings } from '../lib/gpu-usage.js';

interface Opts {
  db: Db;
  gpu: GpuSettings;
  /** Present when metering is on: its live seconds and active count go to `/metrics`, its horizon caps the usage report. */
  meter?: GpuMeter;
}

const error = z.object({ error: z.string() });
const usage = z.object({
  standard: z.literal('osc-gpu-usage/v1'),
  service: z.string(),
  basis: z.literal('allocation'),
  generatedAt: z.string(),
  settledThrough: z.string(),
  hours: z.array(z.object({ hour: z.string(), tenantId: z.string(), resource: z.string(), gpuPool: z.string(), gpuClass: z.string(), seconds: z.number().int().min(0).max(3600) })),
});
const unavailable = (err: unknown) => `The usage store could not be read: ${err instanceof Error ? err.message : String(err)}`;

/** `GET /api/v1/usage/gpu` (osc-gpu-usage/v1): closed UTC-hour buckets, for billing. Registered under the `/api/v1` key hook. */
export async function usageRoutes(app: FastifyInstance, opts: Opts) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get('/usage/gpu', {
    schema: {
      tags: ['usage'],
      description: 'GPU time in closed UTC-hour buckets (osc-gpu-usage/v1). `since`: only hours strictly after this instant. Metering is on when GPU_POOL is set; off, `hours` is empty.',
      querystring: z.object({ since: z.string().optional() }),
      response: { 200: usage, 400: error, 503: error },
    },
  }, async (req, reply) => {
    let since: number | undefined;
    if (req.query.since !== undefined) {
      since = parseInstant(req.query.since);
      if (since === undefined) return reply.code(400).send({ error: 'since must be an ISO 8601 instant, e.g. 2026-10-13T14:00:00Z' });
    }
    const now = Date.now();
    if (opts.gpu.gpuPool === undefined) return emptyUsage(now);
    try {
      return buildUsage(await readBuckets(opts.db), now, since, opts.meter ? (opts.meter.settledThrough() ?? 0) : undefined);
    } catch (err) {
      req.log.error(err);
      return reply.code(503).send({ error: unavailable(err) });
    }
  });
}

/** `GET /metrics` (osc-gpu-usage/v1): Prometheus text for dashboards, never billing. Registered at the top level, behind the same key check. */
export async function metricsRoutes(app: FastifyInstance, opts: Opts) {
  app.get('/metrics', { schema: { hide: true } }, async (req, reply) => {
    let buckets: Awaited<ReturnType<typeof readBuckets>> = [];
    if (opts.gpu.gpuPool !== undefined) {
      try {
        buckets = await readBuckets(opts.db);
      } catch (err) {
        // Not zero: a dashboard must not read an unreadable store as no usage.
        req.log.error(err);
        return reply.code(503).type('text/plain').send(unavailable(err));
      }
    }
    return reply.type('text/plain; version=0.0.4; charset=utf-8').send(buildMetrics(buckets, opts.gpu, { liveSeconds: opts.meter?.liveSeconds(), active: opts.meter?.active() }));
  });
}
