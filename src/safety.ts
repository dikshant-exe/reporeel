import type { BrowserContext } from 'playwright';
import { hostIsPublic } from './netguard.ts';
import { isAllowedLocal } from './egress.ts';

/**
 * Safe exploring is enforced on the network, not by guessing what a button does:
 * anything that could write data is cut off before it leaves the browser.
 */
export async function guard(context: BrowserContext, origin: string): Promise<string[]> {
  const blocked: string[] = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const method = req.method();
    const host = new URL(req.url()).hostname;
    // Nothing on a private network is reachable, whatever the page asks for. The one exception is an exact
    // host:port registered for this job (the local server for a repository's own site), never a whole host or a whole loopback.
    const inline = /^(data|blob|about):/.test(req.url());
    if (!inline && !isAllowedLocal(req.url()) && !(await hostIsPublic(host))) {
      blocked.push(`PRIVATE ${req.url()}`);
      return route.abort();
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      blocked.push(`${method} ${req.url()}`);
      return route.abort();
    }
    if (!req.isNavigationRequest()) return route.continue();
    if (new URL(req.url()).origin !== origin) {
      blocked.push(`LEAVE ${req.url()}`);
      return route.abort();
    }
    // A same-site address can redirect somewhere else, so every hop is looked at before it is followed.
    try {
      const response = await route.fetch({ maxRedirects: 0 });
      const to = response.headers()['location'];
      if (response.status() >= 300 && response.status() < 400 && to && new URL(to, req.url()).origin !== origin) {
        blocked.push(`LEAVE ${new URL(to, req.url()).href}`);
        return route.abort();
      }
      return route.fulfill({ response });
    } catch {
      return route.abort();
    }
  });
  // A websocket can send anything, so it is closed without reaching the server.
  await context.routeWebSocket(/.*/, (ws) => { ws.close(); });
  return blocked;
}

// Second layer: a plain GET link can still delete or sign out, and some apps keep data only in the browser.
const RISKY = /\b(delete|remove|destroy|erase|reset|clear|wipe|trash|log ?in|log ?out|sign ?in|sign ?up|sign ?out|register|subscribe|unsubscribe|buy|purchase|checkout|cart|pay|payment|order|donate|withdraw|transfer|send|submit|share|post|publish|invite|download|upload|install|confirm|cancel)\b/i;

export const isRisky = (text: string): boolean => RISKY.test(text.replace(/[-_/?=&.|]+/g, ' '));
