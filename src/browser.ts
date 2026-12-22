import { chromium, type Browser, type LaunchOptions } from 'playwright';
import { startEgress, type Egress } from './egress.ts';

/**
 * The only way RepoReel starts Chromium. Every launch gets the same security settings:
 *  - the Chromium sandbox is ON (Playwright turns it off unless told otherwise);
 *  - the browser gets a small, named set of environment variables, never the application's secrets.
 * A test fails if any other file calls chromium.launch.
 */

/** Variables Chromium genuinely needs to start, find its files and its fonts. Nothing else is passed on. */
export const BROWSER_ENV_ALLOWLIST = [
  'PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'USER', 'LOGNAME',
  'PLAYWRIGHT_BROWSERS_PATH', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE',
  'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR',
] as const;

export function browserEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of BROWSER_ENV_ALLOWLIST) {
    const v = source[name];
    if (typeof v === 'string' && v !== '') env[name] = v;
  }
  return env;
}

/**
 * Development escape hatch: Chromium refuses to sandbox itself when run as root (some dev containers and
 * sandboxes). It is accepted only outside production, only when named explicitly, and it is announced.
 */
export function sandboxPolicy(source: NodeJS.ProcessEnv = process.env): { sandbox: boolean; warning?: string } {
  if (source.REPOREEL_UNSANDBOXED_DEV !== '1') return { sandbox: true };
  if (source.NODE_ENV === 'production') throw new Error('REPOREEL_UNSANDBOXED_DEV=1 is not allowed in production. Run RepoReel as a non-root user so the Chromium sandbox can work.');
  return { sandbox: false, warning: 'WARNING: the Chromium sandbox is OFF (REPOREEL_UNSANDBOXED_DEV=1). Development only. Never use this on a server that opens strangers\' websites.' };
}

let warned = false;
export type Launcher = (options: LaunchOptions) => Promise<Browser>;

let sharedEgress: Egress | undefined;
/** One connection-checking proxy per process. The engine runs one job per process, so this is one per job. */
async function defaultEgress(): Promise<Egress> {
  if (!sharedEgress) { sharedEgress = await startEgress(); sharedEgress.server.unref(); }
  return sharedEgress;
}

export interface LaunchChoices {
  /** 'web' (default): every connection goes through the egress proxy. 'none': no network at all (used for drawing our own title cards). */
  network?: 'web' | 'none';
  /** A specific proxy, for tests. */
  egress?: Egress;
  launcher?: Launcher;
  env?: NodeJS.ProcessEnv;
}

/** Chromium arguments that keep traffic on the proxy and off direct paths. */
export const NETWORK_ARGS = [
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',                          // Chromium never looks a name up itself; only the proxy does
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',     // no direct UDP around the proxy
  '--disable-quic',
];

export async function launchBrowser(choices: LaunchChoices = {}): Promise<Browser> {
  const source = choices.env ?? process.env;
  const launcher: Launcher = choices.launcher ?? ((o) => chromium.launch(o));
  const policy = sandboxPolicy(source);
  if (policy.warning && !warned) { warned = true; console.error(policy.warning); }
  const server = choices.network === 'none' ? 'http://127.0.0.1:9' : (choices.egress ?? (await defaultEgress())).url;
  return launcher({ chromiumSandbox: policy.sandbox, env: browserEnv(source), args: [...NETWORK_ARGS], proxy: { server, bypass: '<-loopback>' } });
}
