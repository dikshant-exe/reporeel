import type { BrowserContext } from 'playwright';

/**
 * Safe exploring is enforced on the network, not by guessing what a button does:
 * anything that could write data is cut off before it leaves the browser.
 */
export async function guard(context: BrowserContext, origin: string): Promise<string[]> {
  const blocked: string[] = [];
  await context.route('**/*', (route) => {
    const req = route.request();
    const method = req.method();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      blocked.push(`${method} ${req.url()}`);
      return route.abort();
    }
    if (req.isNavigationRequest() && new URL(req.url()).origin !== origin) {
      blocked.push(`LEAVE ${req.url()}`);
      return route.abort();
    }
    return route.continue();
  });
  // A websocket can send anything, so it is closed without reaching the server.
  await context.routeWebSocket(/.*/, (ws) => { ws.close(); });
  return blocked;
}

// Second layer: a plain GET link can still delete or sign out.
const RISKY = /\b(delete|remove|destroy|erase|reset|clear|log ?in|log ?out|sign ?in|sign ?up|sign ?out|register|subscribe|unsubscribe|buy|checkout|pay|order|donate|send|submit|share|post|publish|invite|download|upload|install|confirm|cancel)\b/i;

export const isRisky = (text: string): boolean => RISKY.test(text.replace(/[-_/?=&.]+/g, ' '));
