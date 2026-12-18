# "Why vibe-coded apps fail": RepoReel checked against the 20 points

The list comes from a popular post on why AI-written apps break in production. Each point is answered with what RepoReel actually does, where the test is, and what is still open. "Open" means not done.

| # | Failure | RepoReel | Evidence |
|---|---|---|---|
| 1 | API keys in the frontend | The web pages hold no keys. The only secrets (`GITHUB_TOKEN`, `METRICS_TOKEN`) are server environment variables, and the browser worker gets only `GITHUB_TOKEN`, never anything else. | `test/hygiene.test.ts` scans every tracked file for key patterns and every page for inline or third-party scripts. |
| 2 | No auth or role checks | Accounts (email and password). Deleting a video needs the owner's session or the video's secret delete code. There is one role, the owner. No admin panel exists. | `security.test.ts`: IDOR test, account deletion test. |
| 3 | SQL injection | Every query is parameterised (`?` placeholders). No SQL is built from text. | `security.test.ts`: injection strings in email, link and id. |
| 4 | XSS | Pages build text with `textContent` or an escape function. A strict Content Security Policy blocks inline and outside scripts. | `security.test.ts`: hostile text is loaded into the real job page in Chromium, and no script runs. |
| 5 | Passwords not hashed | Salted scrypt (N=32768). Sessions are stored as a hash of the token. Unknown emails take as long as wrong passwords. | `security.test.ts` |
| 6 | CORS `*` | No CORS header is ever sent. Writes that name another site in `Origin` get 403. Cookies are `HttpOnly; SameSite=Strict` (and `Secure` over https). | `security.test.ts`, `hygiene.test.ts` |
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
| 17 | No tests | 80+ automated tests, run on every push. | CI |
| 18 | Copy-paste, no structure | One module per job (see `docs/ARCHITECTURE.md`). | |
| 19 | Prompt fix equals new bugs | Every bug found by a real run got a test first (redirects, hangs, blank-scene check, and others). | git history |
| 20 | Can't debug your own code | `docs/RUNBOOK.md` says where to look and what to do. | |

## What is still open or weak
- Email verification and password reset do not exist (there is no email service). A forgotten password means a new account.
- The video engine opens strangers' websites. The guard blocks private addresses on every request, but a DNS answer that changes between our check and the browser's own lookup is a residual risk. Run workers in a network that cannot reach private ranges (see Docker notes in the runbook).
- Rate limits live in one process's memory.
- The terms and privacy pages are drafts and need a lawyer before launch.
