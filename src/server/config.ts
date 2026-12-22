import type { AppOptions } from './app.ts';

export interface Config { host: string; port: number; app: AppOptions }

const num = (env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, but it is "${raw}".`);
  return n;
};

/** Reads the settings from the environment and refuses to start on a wrong one, saying which. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const publicUrl = env.PUBLIC_URL || undefined;
  if (publicUrl && !/^https?:\/\/[\w.-]+(:\d+)?$/.test(publicUrl)) throw new Error(`PUBLIC_URL must look like https://your.domain with no path and no trailing slash, but it is "${publicUrl}".`);
  if (env.METRICS_TOKEN !== undefined && env.METRICS_TOKEN.length > 0 && env.METRICS_TOKEN.length < 16) throw new Error('METRICS_TOKEN must be at least 16 characters.');
  const host = env.HOST || '127.0.0.1';
  if (publicUrl?.startsWith('https://') && env.COOKIE_SECURE === '0') throw new Error('COOKIE_SECURE=0 cannot be combined with an https PUBLIC_URL.');
  return {
    host,
    port: num(env, 'PORT', 8080, 1, 65535),
    app: {
      dataDir: env.DATA_DIR || 'data',
      perHour: num(env, 'RATE_PER_HOUR', 5, 1, 1000),
      perHourSignedIn: num(env, 'RATE_PER_HOUR_SIGNED_IN', 15, 1, 1000),
      maxWaiting: num(env, 'MAX_WAITING', 20, 1, 1000),
      retentionHours: num(env, 'RETENTION_HOURS', 24, 1, 24 * 30),
      perMinute: num(env, 'REQUESTS_PER_MINUTE', 300, 10, 100000),
      backupEveryHours: num(env, 'BACKUP_EVERY_HOURS', 24, 0, 24 * 30),
      trustProxy: env.TRUST_PROXY === '1',
      metricsToken: env.METRICS_TOKEN || undefined,
      secureCookies: env.COOKIE_SECURE === '1' ? true : undefined,
      publicUrl,
    },
  };
}
