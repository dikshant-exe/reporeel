# RepoReel: architecture and plan

## What exists today (the engine, in `src/`)
| Module | Job |
|---|---|
| `repo.ts` | Parse a repo link, read facts from GitHub, find the live site (homepage, GitHub Pages, static `index.html`). |
| `netguard.ts` | Only public http(s) addresses are ever opened. Blocks private, loopback, link-local and metadata IPs, checks DNS answers. |
| `safety.ts` | Network-level guard on every browser request: no writes, no leaving the site, no private hosts, no websockets. |
| `scout.ts` | Opens the site at phone size, tries each safe control on a fresh load, measures what changed. |
| `director.ts` | Ranks moments, writes `storyboard.json`. Fails loudly instead of padding. |
| `camera.ts` | Replays the storyboard and films it at 2x. |
| `editor.ts` / `render.ts` / `verify.ts` | Frames, ffmpeg cutting, final checks. |
| `audio.ts` | Generated music and tap sounds, optional user music. |

## The decision about the product
The master mission asks for a hosted service (website, accounts, queue, workers, storage). This sandbox cannot host one, so it is built as code that can be deployed, in this order:

1. **Engine hardening** (this milestone): honest scene counts, SSRF guard, Enter typing, audit.
2. **Web app**: a small Node server (no framework needed for the API) serving a static site. Pages: landing, generate, progress, result, history, settings, docs, terms, privacy, 404.
3. **Jobs**: SQLite (`node:sqlite`) for jobs and users, a worker process that takes one job at a time, files on disk behind a storage interface (so S3/R2 can be added). Progress comes from real pipeline stages, never from a timer.
4. **Templates and zoom**: Playwright-rendered stills plus ffmpeg, so one engine and several looks.
5. **Voice and captions**: provider interface. Default provider is free and local (espeak-ng if installed); paid providers are optional plug-ins. SRT/VTT come from the storyboard timings.
6. **Accounts, security, legal, SEO.**
7. **Full test pass, deploy docs.**

Why not a hosted queue service or paid AI: the master prompt for this project says no paid APIs and no required backend secrets, and a stranger should be able to self-host with `docker run`.

## Security stance
- Links from strangers go through `assertPublicUrl` and every browser request is checked again (redirects, sub-requests, DNS changes).
- The main page host is checked before opening, and every request's host is re-resolved (30s cache). Chromium does its own DNS lookup, so a very fast DNS change between our check and its lookup is a residual risk. Pinning the resolved IP with `--host-resolver-rules` is the planned fix for the main host. Run workers in a network namespace that cannot reach private ranges as the real defence.
- Repositories are never built or run; only their already-live site, or a static `index.html`, is opened.
