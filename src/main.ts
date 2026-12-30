import { loadConfig } from './config.js';
import { connectDb, initDb } from './db/index.js';
import { buildServer } from './server.js';
import { createGpuMeter } from './lib/gpu-meter.js';
import { startStallWatch } from './lib/stall-watch.js';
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
  // The stall log (#343). The hook is added before listen, as Fastify takes no hook after it.
  let stopStallWatch = () => {};
  app.addHook('onClose', async () => stopStallWatch());
  await app.listen({ port: config.port, host: '0.0.0.0' });
  stopStallWatch = startStallWatch(app.log);
  if (meter) {
    await meter.start();
    app.log.info(`GPU metering on: pool ${config.gpuPool}, class ${config.gpuClass}.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
