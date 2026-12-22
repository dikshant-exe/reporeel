# Architecture

One Node 22 program, one container. Written in TypeScript and run with `tsx` (no build step).

```
browser ──HTTP──> src/server/app.ts ──> SQLite (node:sqlite)  <── src/server/worker.ts
                       │  serves web/*                                   │ spawns, one at a time, 12 min limit
                       │  /data/jobs/<id>/…  <───────────────────────────┘
                                                                  node src/cli.ts reel <link> …
                                                                   └─ the video engine (src/)
```

## Engine (`src/`), also usable alone from the command line

| Module | Job |
|---|---|
| `repo.ts` | Parse a repo link, read facts from GitHub, find the live site (homepage field, GitHub Pages, static `index.html`). |
| `netguard.ts` | Only public http(s) addresses are opened. Blocks private, loopback, link-local and metadata IPs; checks DNS answers; follows redirects hop by hop. |
| `safety.ts` | Guard on every browser request: no non-GET, no leaving the site, no private hosts, no websockets. |
| `scout.ts` | Opens the site at phone size, tries each safe control on a fresh browser, measures what changed (including type-then-Enter and the controls that appear). |
| `director.ts` | Ranks moments, writes the storyboard (2 or 3 scenes). Fails loudly instead of padding. |
| `storyboard.ts` | The storyboard file format and its checker. |
| `camera.ts` | Replays the storyboard and films it with a screenshot loop at 2x. |
| `layouts.ts`, `editor.ts` | Three shapes (9:16, 1:1, 16:9), title card, caption layer, zoom, fades; ffmpeg cutting. |
| `render.ts`, `verify.ts` | The render pipeline, and checks of the finished file (size, length, not blank, screen changes, audio level). |
| `audio.ts`, `voice.ts`, `subtitles.ts` | Generated music and tap sounds; espeak-ng narration fitted to each scene with music ducking; SRT and VTT. |
| `brand.ts` | Logo check (bytes, size, no SVG) and brand options. |
| `reel.ts`, `cli.ts` | The whole link-to-video pipeline and the command line. |

## Server (`src/server/`)

`app.ts` (routes, security headers, CSRF check, rate limits), `config.ts` (settings, validated at start), `db.ts` (numbered migrations, jobs, users, sessions, backup), `worker.ts` (queue loop, engine process), `auth.ts` (scrypt hashes, sessions), `limits.ts`, `log.ts` (JSON lines), `backup.ts`, `main.ts`.

Job states: `queued → running → done | failed`. A crash leaves a job `running`; at the next start it is put back in the line once, and failed with a plain message if it was already retried.

## Security stance
- Links from strangers go through `assertPublicUrl`; every browser request is checked again (redirects, sub-requests, private hosts). Chromium does its own DNS lookup, so a very fast DNS change between our check and its lookup is a residual risk (DNS rebinding); a network-level egress policy in the host is the proper complement.
- The engine process gets only PATH, HOME, GITHUB_TOKEN and PLAYWRIGHT_BROWSERS_PATH, never the server's other secrets.
- One throwaway browser per trial, so no page state or cookies carry from one site to another or between jobs.
- Full checklist: `docs/HARDENING.md`.

## Scaling limits (real, not planned away)
- **One instance only.** The queue is one loop in one process; rate limits and request counters are in memory; SQLite is one file. Two copies would double the throughput limits and split the rate limits.
- One video at a time (about 1 to 3 minutes each, up to 3 GB of memory). Waiting jobs are capped by `MAX_WAITING`.
- Files are on local disk under `DATA_DIR`. Moving to several machines would need shared storage and a real queue.

## Why these choices
No paid APIs and no required secrets, so a stranger can self-host with `docker run`. Node's built-in SQLite and test runner keep dependencies to two (Playwright, tsx). Phone width only keeps the footage consistent and the layouts simple.
