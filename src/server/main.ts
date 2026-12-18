import { createApp } from './app.ts';
import { log } from './log.ts';

const port = Number(process.env.PORT ?? 8080);
const app = createApp({
  dataDir: process.env.DATA_DIR ?? 'data',
  perHour: Number(process.env.RATE_PER_HOUR ?? 5),
  maxWaiting: Number(process.env.MAX_WAITING ?? 20),
  retentionHours: Number(process.env.RETENTION_HOURS ?? 24),
  trustProxy: process.env.TRUST_PROXY === '1',
  metricsToken: process.env.METRICS_TOKEN,
  secureCookies: process.env.COOKIE_SECURE === '1' ? true : undefined,
  publicUrl: process.env.PUBLIC_URL,
  perHourSignedIn: Number(process.env.RATE_PER_HOUR_SIGNED_IN ?? 15),
  perMinute: Number(process.env.REQUESTS_PER_MINUTE ?? 300),
  backupEveryHours: Number(process.env.BACKUP_EVERY_HOURS ?? 24),
});
app.server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`RepoReel is running at http://${process.env.HOST ?? '127.0.0.1'}:${port}/`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void app.close().then(() => process.exit(0)));

// A crash in one request or job must be written down, not silently swallowed.
process.on('unhandledRejection', (e) => log('unhandled_rejection', { message: String((e as Error)?.message ?? e).slice(0, 300) }));
process.on('uncaughtException', (e) => { log('uncaught_exception', { message: e.message.slice(0, 300) }); process.exit(1); });
