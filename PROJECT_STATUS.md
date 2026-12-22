# RepoReel: project status (frozen release candidate)

Frozen at the commit that contains this file (the last commit on) branch `release-candidate`, pull request #12 (open, not merged, targets `main`). Development is paused until a real release is planned. This file is the handoff; `docs/STATUS.md` is the detailed history of what was verified at each milestone.

## Product overview
Paste a GitHub repository link or a live website link. RepoReel opens the real app at phone size, tries its safe controls, keeps the moments where the screen visibly changes, and renders a 15 to 20 second video of the app working, with generated music, tap sounds, optional narration, subtitles and optional branding. Every scene is footage of what the app really did. If fewer than two real moments are found it stops with a plain-English reason instead of padding. Shapes: 9:16, 1:1, 16:9. Sizes: 1080 and 720. It is a release candidate, not a launched service.

## Architecture and stack
- TypeScript on Node 22 (run with `tsx`), Playwright 1.63 with Chromium, ffmpeg/ffprobe, espeak-ng for narration, `node:sqlite`, `node:test`. Two runtime npm packages.
- Engine pipeline: parse link, GitHub facts, resolve target (homepage, GitHub Pages, or clone and serve a static `index.html`), scout the page, rank moments, write a storyboard, film with a CDP screenshot loop, edit with ffmpeg, add audio, verify (size, length, not blank, screen moves, audio levels).
- Website and queue (`src/server/`): plain Node HTTP server, SQLite with numbered migrations, accounts (scrypt), one worker that runs each job as a separate engine process (12 minute limit, own process group), web pages in `web/`.
- Security layers: `src/browser.ts` (the only place Chromium starts: sandbox on, secret-free environment, all traffic via proxy), `src/egress.ts` (connection-checking proxy), `src/netguard.ts` (global-unicast address allowlist), `src/fsguard.ts` and `src/serve.ts` (symlink scan, safe file server, clone limits), `src/server/worker.ts` (stop and cleanup lifecycle).
- Deployment: one Docker image (`mcr.microsoft.com/playwright:v1.63.0-noble`, user `pwuser`), `docker/seccomp-chromium.json`, `docker/egress-firewall.sh`. More detail: `docs/ARCHITECTURE.md`, `docs/DEPLOY.md`, `docs/RUNBOOK.md`, `docs/API.md`.

## Completed functionality
Link to video through the CLI and the website; three looks; calm/upbeat/no music; eight synthetic narration voices; captions (`.srt`, `.vtt`); brand colour, title and end text, logo upload; short and standard length; accounts with a video list; per-video delete codes; retention sweep; daily database backups; rate limits and queue cap; health and metrics endpoints; sitemap and structured data; real end-to-end tests of the site.

## Security improvements (the remediation of the pre-merge review)
- A1: a cloned repository containing any symbolic link or special file is rejected before it is served; the file server independently refuses traversal, odd encodings and links and opens files with `O_NOFOLLOW`; Chromium gets only an allowlisted environment (no `GITHUB_TOKEN`, `METRICS_TOKEN`).
- A2/B1/B2: every browser request goes through a proxy that looks a name up once, requires every answer to be a public address and connects to that checked address; Chromium's own DNS is off; the local exception is one exact `ip:port` for one job; IP classification is an allowlist (so `[::7f00:1]`, mapped, compatible, 6to4 and NAT64 forms are refused).
- A3: Chromium runs with its sandbox on in a non-root container with a custom seccomp profile, no capabilities and `no-new-privileges`; the server refuses to start with the sandbox disabled in production.
- A4/B4: deleting an account marks it, cancels queued jobs, stops the running engine's whole process group, and only then deletes files and rows; restarts stop leftover engines before recovery; an hourly sweep removes folders no job owns.
- B3 clone limits (shallow, 90 s, 150 MB, 20,000 files, 40 MB per file, depth 30); B5 identical registration answer; B6 `Origin: null` gets 403; HSTS is the HTTPS proxy's job (documented).

## Test and CI evidence
- Local, last full run: `npx tsx --test test/*.test.ts` gave 135 of 135 passing (sandbox switched off locally because the build sandbox runs as root); `npx tsc --noEmit` clean; `npm audit --audit-level=high` 0 vulnerabilities. There is no linter.
- GitHub Actions on `6e3af06`, the last code commit before the freeze (verified by query): `CI` test (push and pull request) success, with the Chromium sandbox on; `audit` (both) success; `Docker image` success; `Picking test` success.
- **Workflows that did not run on `6e3af06`:** `Website end to end` and `reel`. They are triggered by changes to their own files or by hand, and were not touched. `Website end to end` last passed on `bd9568d`. Nothing was re-run for the freeze.
- Docker workflow evidence (from the run on `bd9568d`; the `6e3af06` run succeeded with the same steps): non-root user, `CapEff` zero, seccomp filter, sandbox ACTIVE from the running processes, server refuses to start unsandboxed, the egress script blocks the host and private IPv4 targets while a public site stays reachable, real h264 1080x1920 video.
- Key regression tests: `test/symlinks.test.ts` (includes a real video of a malicious repo, read back with OCR; it fails against the old file server), `test/egress.test.ts`, `test/browser.test.ts`, `test/deletion.test.ts`, `test/ui.test.ts` (sign-up in a real browser), `test/security.test.ts`, `test/journey.test.ts`.

## Known limitations
- DNS rebinding was tested only with a stand-in resolver, not a real hostile DNS server.
- The egress proxy and the seccomp profile are project-written code with no third-party review; the profile is a denylist, weaker than Docker's default.
- The proxy cannot see inside HTTPS tunnels; "never submit anything" on https sites relies on the page-level guard and the explorer.
- The IPv6 part of the firewall script is untested on a live IPv6 network (supported setup: IPv6 off).
- The Chromium sandbox needs a host that allows unprivileged user namespaces.
- No real GitHub repository link was run through the whole pipeline from the build sandbox (it cannot reach GitHub); live sites and local clones were.
- Audio and narration have never been listened to by a person; real-site video quality on the final build was not watched.
- No email verification or password reset; a registered email can still be inferred by registering then signing in.
- Anyone with a video link can watch it; backups can hold a deleted account for up to 7 days.
- Single instance only (rate limits and the worker live in memory). Terms and privacy pages are drafts.
- No licence has been chosen (see `THIRD_PARTY.md`); that is the owner's decision.

## Remaining public-launch requirements
1. Apply and verify network egress filtering on the real host (RUNBOOK probes, IPv6 included if enabled). Mandatory.
2. Run with the seccomp profile, as non-root, and confirm `scripts/sandbox-check.ts` prints ACTIVE on the host.
3. Independent security review of `src/egress.ts`, the seccomp profile and the account-deletion lifecycle.
4. Run a real GitHub-link video on the deployed host, watch it, and listen to the audio and each voice.
5. Put HTTPS and HSTS in front; set `PUBLIC_URL`, `COOKIE_SECURE`, `TRUST_PROXY`, `METRICS_TOKEN`; copy backups off the machine; add uptime monitoring.
6. Lawyer review of terms and privacy; choose a licence; decide who handles reports about a video.
7. Decide on email verification and password reset before relying on accounts.
8. Owner approval, then merge PR #12 (not done, by instruction).

## Resuming development
- `git checkout release-candidate && npm ci && npx playwright install chromium`; also install ffmpeg, espeak-ng and tesseract-ocr (the symlink pipeline test reads video frames with OCR).
- Tests: `npx tsx --test test/*.test.ts` (about 12 minutes; as root add `REPOREEL_UNSANDBOXED_DEV=1`, never in production), `npx tsc --noEmit`, `npm audit`.
- `node_modules` must come from `npm ci` with the committed lock file.
- On GitHub runners CI sets `kernel.apparmor_restrict_unprivileged_userns=0` so the sandbox can run.
- Rules that must keep holding: Chromium starts only in `src/browser.ts` (a test enforces it); no `--no-sandbox`; never submit, log in, buy or delete on a visited site; real footage only; no paid APIs; fail loudly; never merge without the owner's approval.
- Start with the launch requirements above; do not add features before items 1 to 4 are done.

## Freeze note
The first CI run after adding this file failed one test, `test/deletion.test.ts` ("deleting an account while its video is being made"), because the stand-in engine finished before the slow runner started the deletion: a timing weakness in the test, not in the product. The test's engine now runs longer (8 s and 6 s); nothing in `src/` changed. See the final report for the CI result of that fix.
