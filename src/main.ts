import { loadConfig } from './config.js';
import { connectDb, initDb } from './db/index.js';
import { buildServer } from './server.js';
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
  const app = await buildServer(config, db, services);
  await app.listen({ port: config.port, host: '0.0.0.0' });
  if (config.tamsRetentionMinutes && services.tams) {
    startRetention(services.tams, config.tamsRetentionMinutes, (m) => app.log.warn(m));
    app.log.info(`TAMS retention: segments older than ${config.tamsRetentionMinutes} minutes are deleted every minute.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
