import { createApp } from './app.ts';

const port = Number(process.env.PORT ?? 8080);
const app = createApp({
  dataDir: process.env.DATA_DIR ?? 'data',
  perHour: Number(process.env.RATE_PER_HOUR ?? 5),
  maxWaiting: Number(process.env.MAX_WAITING ?? 20),
  retentionHours: Number(process.env.RETENTION_HOURS ?? 24),
  trustProxy: process.env.TRUST_PROXY === '1',
});
app.server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`RepoReel is running at http://${process.env.HOST ?? '127.0.0.1'}:${port}/`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void app.close().then(() => process.exit(0)));
