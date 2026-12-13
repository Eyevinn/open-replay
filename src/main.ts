import { loadConfig } from './config.js';
import { connectDb, initDb } from './db/index.js';
import { buildServer } from './server.js';
import { createGpuMeter } from './lib/gpu-meter.js';
import { startRetention } from './lib/tams-retention.js';
import { buildServices } from './services.js';

async function main() {
  const config = loadConfig();
  if (!config.apiKey) {
    console.warn('[security] API_KEY is not set: all /api/v1 routes are unauthenticated.');
  }
  const db = connectDb(config);
  await initDb(db, config.couchdbName);
  const services = buildServices(config);
  // GPU metering (#71): only with GPU_POOL. Without it nothing is written and Strom is not polled for it.
  const meter = createGpuMeter(config, db, services.strom, (m) => console.warn(m));
  if (meter) services.gpuMeter = meter;
  const app = await buildServer(config, db, services);
  await app.listen({ port: config.port, host: '0.0.0.0' });
  if (meter) {
    await meter.start();
    app.log.info(`GPU metering on: pool ${config.gpuPool}, class ${config.gpuClass}.`);
  }
  if (config.tamsRetentionMinutes && services.tams) {
    startRetention(services.tams, config.tamsRetentionMinutes, (m) => app.log.warn(m));
    app.log.info(`TAMS retention: segments older than ${config.tamsRetentionMinutes} minutes are deleted every minute.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
