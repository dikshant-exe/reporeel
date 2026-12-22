# "Why vibe-coded apps fail": RepoReel checked against the 20 points

The list comes from a popular post on why AI-written apps break in production. Each point is answered with what RepoReel actually does, where the test is, and what is still open. "Open" means not done.

| # | Failure | RepoReel | Evidence |
|---|---|---|---|
| 1 | API keys in the frontend | The web pages hold no keys. The only secrets (`GITHUB_TOKEN`, `METRICS_TOKEN`) are server environment variables. The web server holds both; the video-engine child process gets `GITHUB_TOKEN` (to read repositories) and no other secret; Chromium gets no secret at all (a fixed allowlist of non-secret variables such as `PATH` and `HOME`, checked by reading the running browser's environment). See the table below. | `test/hygiene.test.ts` scans every tracked file for key patterns and every page for inline or third-party scripts. |
| 2 | No auth or role checks | Accounts (email and password). Deleting a video needs the owner's session or the video's secret delete code. There is one role, the owner. No admin panel exists. | `security.test.ts`: IDOR test, account deletion test. |
| 3 | SQL injection | Every query is parameterised (`?` placeholders). No SQL is built from text. | `security.test.ts`: injection strings in email, link and id. |
| 4 | XSS | Pages build text with `textContent` or an escape function. A strict Content Security Policy blocks inline and outside scripts. | `security.test.ts`: hostile text is loaded into the real job page in Chromium, and no script runs. |
| 5 | Passwords not hashed | Salted scrypt (N=32768). Sessions are stored as a hash of the token. Unknown emails take as long as wrong passwords. | `security.test.ts` |
| 6 | CORS `*` | No CORS header is ever sent. Writes whose `Origin` names another site, is `null`, or is not a web address get 403. Cookies are `HttpOnly; SameSite=Strict` (and `Secure` over https). | `security.test.ts`, `hygiene.test.ts` |
| 7 | `.env` pushed to GitHub | `.gitignore` covers `.env*`, keys, databases and data. A test fails the build if one is tracked or a secret pattern appears. GitHub's own secret scanning is also worth switching on in repository settings (open: a setting only the owner can change). | `hygiene.test.ts` |
| 8 | No rate limit | Per hour per person for videos (5 anonymous, 15 signed in), 300 requests a minute per visitor, 8 sign-in attempts per 15 minutes, 5 sign-ups an hour, and a cap on the whole queue. In memory, so one server process only (open: a shared store if you run several). | `server.test.ts`, `security.test.ts` |
| 9 | IDOR (`/user/2`) | Video ids are 96-bit random. The "my videos" list returns only your own. Anyone who has a video's link can view it (like an unlisted video). They cannot delete it. | `security.test.ts` |
| 10 | Outdated npm packages | Lock file committed, `npm audit` fails CI on high severity, weekly Dependabot pull requests for npm, Actions and Docker. Only 2 runtime packages. | `ci.yml`, `.github/dependabot.yml` |
| 11 | No database schema planning | Numbered, one-way migrations with a version table, foreign keys on, indexes on the lookups used. An old database upgrades without losing rows. | `security.test.ts`: migration test |
| 12 | N+1 queries | Each page of data is one query (`/api/my/jobs`, stats). No loops of queries. | code review |
| 13 | No caching | Pages and assets: 5 minute cache plus ETag and 304. Finished videos support range requests. Open: no CDN or shared cache. | `security.test.ts` (ETag) |
| 14 | Zero error handling | Every request is wrapped, jobs fail with a plain-English reason, the engine runs in a separate process with a 12 minute limit, crashed jobs are retried once, unhandled errors are logged. | `server.test.ts` |
| 15 | No logs or monitoring | One JSON log line per action (no passwords, links or addresses). `/api/health` for uptime checks. `/api/metrics` (needs `METRICS_TOKEN`) reports counts, queue age and average job time. Open: nothing watches the metrics or alerts you. Connect your own uptime monitor. | `security.test.ts` |
| 16 | No backups or rollback | A consistent backup of the database daily (7 kept) and on demand with `npm run backup`. Open: backups are on the same disk. Copy `data/backups` somewhere else. Videos are temporary by design. Rollback is by redeploying a previous commit or image. | `security.test.ts` |
| 17 | No tests | 135 automated tests (the number `npm test` prints), run on every push. | CI |
| 18 | Copy-paste, no structure | One module per job (see `docs/ARCHITECTURE.md`). | |
| 19 | Prompt fix equals new bugs | Every bug found by a real run got a test first (redirects, hangs, blank-scene check, and others). | git history |
| 20 | Can't debug your own code | `docs/RUNBOOK.md` says where to look and what to do. | |

## Security boundaries: what is enforced where

**Enforced by RepoReel at runtime (code, with tests):**

| Guarantee | How | Test |
|---|---|---|
| A repository's files are served only from inside its cloned folder | After the clone, an `lstat` walk rejects any symbolic link, special file, or limit overrun *before* anything is served; the file server separately decodes the path once, refuses `..`, `\`, `%00`, double encoding and absolute paths, refuses any symlink component, and opens files with `O_NOFOLLOW`, then checks the open descriptor is a regular file still under the root | `test/symlinks.test.ts` (including a real video of a malicious fixture, read back with OCR) |
| Chromium never receives the server's secrets | Allowlisted environment in `src/browser.ts`, the only place Chromium is started | `test/browser.test.ts` reads `/proc/<pid>/environ` of the real browser |
| The Chromium sandbox is on | `chromiumSandbox: true` on every launch; the only way off is `REPOREEL_UNSANDBOXED_DEV=1` outside production, and the server refuses to start with it in production | `test/browser.test.ts`, `scripts/sandbox-check.ts` |
| Browser requests only reach public addresses (plus one exact local address for one job) | Every browser request goes through `src/egress.ts`: one lookup, every answer must be globally routable unicast, then it connects to the address it checked. Chromium's own DNS is switched off | `test/egress.test.ts` (with real Chromium, a stand-in resolver that turns hostile after the first answer, and other loopback ports) |
| Links and redirects to non-public addresses are refused | `isGlobalUnicast` accepts only ordinary public addresses (all IPv4 special-use ranges; IPv6 only inside `2000::/3` minus documentation, 6to4 and similar; IPv4 inside IPv6 is judged as IPv4, so `[::7f00:1]`, `[::ffff:127.0.0.1]` and `[64:ff9b::7f00:1]` are refused) | `test/egress.test.ts`, `test/netguard.test.ts` |
| Deleting an account stops its work first, then deletes its files | `deleting` mark, queued jobs cancelled, engine process group stopped (bounded wait, then SIGKILL), only then files and rows removed; stray folders swept after a grace period | `test/deletion.test.ts` |
| A restart never runs one job twice at once | Shutdown stops the engine; at start, engines recorded in `/data/engines` are stopped before the queue is read | `test/deletion.test.ts` |
| Repository resource limits | Shallow clone, 90 s, 150 MB, 20,000 files, 40 MB per file, depth 30, no submodules or hooks | `test/symlinks.test.ts` |

**Depend on how you deploy it (RepoReel cannot guarantee these):**

| Requirement | Why | Where |
|---|---|---|
| Network egress filtering from the container (private, loopback, link-local, metadata, host) | The proxy above is application code, written for this project and not independently audited; a browser exploit can bypass an application setting. The kernel-level rule is the layer that holds | `docs/DEPLOY.md`, `docker/egress-firewall.sh` (tested on a GitHub runner only) |
| The container runs as non-root with `docker/seccomp-chromium.json`, all capabilities dropped, `no-new-privileges` | Chromium's sandbox needs unprivileged user namespaces; running without it would mean running without the sandbox | `docs/DEPLOY.md`, Docker workflow |
| HTTPS and HSTS at the reverse proxy | RepoReel speaks plain HTTP behind the proxy and does not send HSTS | `docs/DEPLOY.md` |
| One server process | Rate limits and the single worker live in memory | `docs/DEPLOY.md` |

## What is still open or weak
- DNS rebinding was **not** exercised against a real hostile DNS server. It was tested with a stand-in resolver that answers "public" once and "loopback" afterwards, through real Chromium and the real proxy. RepoReel does not claim that an application-level DNS check alone prevents rebinding; that is why egress filtering is mandatory.
- The connection-checking proxy (`src/egress.ts`) is code written for this project. It handles plain HTTP and `CONNECT` tunnels only. It refuses non-GET methods for plain http, but cannot see inside HTTPS tunnels, so "never submit anything" for https sites is enforced by the page-level request guard in `src/safety.ts` and the explorer, not by the proxy.
- The IPv6 part of `docker/egress-firewall.sh` is untested on a live IPv6 network. It has not been reviewed by a third party.
- `docker/seccomp-chromium.json` is a denylist profile written for this project; Docker's default is a stricter allowlist. Chromium cannot start its sandbox under Docker's default profile without extra privileges, so this is the trade made instead of switching the sandbox off.
- The sandbox was verified active (a non-root user, renderer with a seccomp filter, `no-new-privs` and its own user namespace) in this build environment and is checked in the Docker workflow. The GPU process is not seccomp-sandboxed in headless software rendering; that is Chromium's behaviour, not a setting here.
- Registration answers identically whether or not an email exists, and signs nobody in. A person who then tries to sign in with an email that already exists gets "wrong email or password", so the existence of an account can still be inferred by someone willing to register and then sign in. Fully hiding it needs email verification, which does not exist.
- Email verification and password reset do not exist (there is no email service). A forgotten password means a new account.
- Anyone with a video's link can watch it. There is no per-viewer access control.
- Rate limits live in one process's memory.
- Backups of the database (up to 7 days) can contain an account deleted since the backup was taken.
- The terms and privacy pages are drafts and need a lawyer before launch.
