import { createApp } from './app.ts';
import { log } from './log.ts';
import { loadConfig } from './config.ts';
import { sandboxPolicy } from '../browser.ts';

let config;
try { config = loadConfig(); } catch (e) { console.error(`RepoReel did not start: ${(e as Error).message}`); process.exit(2); }
try { sandboxPolicy(process.env); } catch (e) { console.error(`RepoReel did not start: ${(e as Error).message}`); process.exit(2); }
const { host, port } = config;
const app = createApp(config.app);
app.server.listen(port, host, () => console.log(`RepoReel is running at http://${host}:${port}/`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void app.close().then(() => process.exit(0)));

// A crash in one request or job must be written down, not silently swallowed.
process.on('unhandledRejection', (e) => log('unhandled_rejection', { message: String((e as Error)?.message ?? e).slice(0, 300) }));
process.on('uncaughtException', (e) => { log('uncaught_exception', { message: e.message.slice(0, 300) }); process.exit(1); });
