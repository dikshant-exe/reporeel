# RepoReel

Paste a GitHub repository link or a live website link. RepoReel opens the real app at phone size, tries its safe controls, keeps the moments where the screen visibly changes, and renders a 15 to 20 second video of the app working, with generated music, tap sounds, optional narration and subtitles. Nothing is invented: every scene is footage of what the app did when RepoReel used it. If it cannot find at least two real moments, it stops and says why instead of padding.

**Status: a release candidate under test, not a launched service.** See [PROJECT_STATUS.md](PROJECT_STATUS.md) for the frozen state, limitations and launch requirements, and [docs/STATUS.md](docs/STATUS.md) for exactly what has and has not been verified.

## What you get

`reel.mp4` plus `thumbnail.png`, `caption.txt` (a post caption), `captions.srt`, `captions.vtt`, `storyboard.json`, `story.txt` and, when narration is on, `narration.wav`.

Options: shape (vertical 9:16, square 1:1, wide 16:9), size (1080 or 720), look (cinematic, clean, minimal), music (calm, upbeat, off), narration voice (8 synthetic espeak voices), length (short 15s, standard up to 20s), brand colour, title text, end text, and a PNG or JPEG logo.

## Quick start

Needs Node 22, ffmpeg, espeak-ng (for narration) and Chromium.

```
npm ci
npx playwright install chromium
npm run demo                      # films the bundled demo app into out/demo/reel.mp4
npm run reel -- https://github.com/owner/repo
npm run reel -- https://some-site.example --format square --style clean --voice us-female
```

CLI: `reel <link> [--out dir] [--format portrait|square|landscape] [--resolution 1080|720] [--style cinematic|clean|minimal] [--mood calm|upbeat] [--music file] [--voice id] [--length short|standard] [--accent #rrggbb] [--title text] [--cta text] [--logo file.png] [--silent] [--allow-local]`. It prints progress and exits non-zero with `FAILED: <reason>` on failure. `render <storyboard.json>` renders a hand-written storyboard.

## The website

```
npm start                         # http://127.0.0.1:8080
```

Pages: home (make a video), job (progress, preview, downloads), history, account, docs, terms, privacy. Jobs run one at a time in a separate engine process with a 12 minute limit; the page shows real stages (checking, reading, finding, exploring, planning, filming).

### Settings (environment variables)

The server refuses to start on a wrong value and says which.

| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | 8080, 127.0.0.1 | Where to listen (the Docker image uses 0.0.0.0) |
| `DATA_DIR` | `data` | Database, videos, backups. Must persist |
| `PUBLIC_URL` | unset | `https://your.domain`; turns on sitemap, canonical links, structured data |
| `COOKIE_SECURE` | auto | `1` forces the Secure cookie flag |
| `TRUST_PROXY` | 0 | `1` only behind your own reverse proxy |
| `RATE_PER_HOUR`, `RATE_PER_HOUR_SIGNED_IN` | 5, 15 | Videos per hour, per visitor or account |
| `MAX_WAITING` | 20 | Queue length before "busy" |
| `RETENTION_HOURS` | 24 | Videos are deleted after this (1 to 720 hours) |
| `REQUESTS_PER_MINUTE` | 300 | Per-visitor request limit |
| `BACKUP_EVERY_HOURS` | 24 | Database backup interval, 0 turns off, 7 kept |
| `METRICS_TOKEN` | unset | 16+ characters; enables `/api/metrics` |
| `GITHUB_TOKEN` | unset | Optional, raises GitHub's lookup limit |

## Safety

Never submits forms, logs in, buys, deletes or sends; stays on the page's own site; refuses links to private, loopback and link-local addresses and checks every redirect; sends every browser request through a small connection-checking proxy that only connects to public addresses (plus, for a repository without a website, the one local address it is serving that job from); serves repository files only from inside the cloned folder and rejects repositories that contain symbolic links; runs Chromium with its sandbox on and without the server's secrets; stops a job and its browser when its account is deleted; treats page and README text as data; stores passwords only as scrypt hashes. Details and the 20-point checklist: [docs/HARDENING.md](docs/HARDENING.md). Known gaps are listed in [docs/STATUS.md](docs/STATUS.md).

**Limits of those guarantees.** These checks are application code. A hostile site is not stopped from reaching your internal network by RepoReel alone: you must also block private ranges, loopback, link-local and the cloud metadata address at the network, from the container (`docs/DEPLOY.md`, "Mandatory: egress filtering"), and start the container with the sandbox-capable security profile. RepoReel does not claim that checking an address in the application prevents DNS rebinding; the connection-checking proxy removes the second lookup for browser requests, and the firewall is the layer that holds even if that proxy is bypassed. A public deployment without them is not safe.

## More

- [Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Deploying](docs/DEPLOY.md) · [Runbook](docs/RUNBOOK.md) · [Status](docs/STATUS.md)
- [Third-party software and assets](THIRD_PARTY.md)
- Tests: `npm test` (about 6 minutes, makes real videos), `npm run typecheck`, `npm run audit`.

## Limitations

Phone-width only. Sites that need a login, hide everything behind forms, or have no safe controls cannot be demonstrated and are refused with a reason. Narration uses a clearly synthetic voice. Single instance only: rate limits and the queue are in this process. Terms and privacy are drafts that need a lawyer. No email verification or password reset exists. No licence has been chosen yet (see THIRD_PARTY.md).
