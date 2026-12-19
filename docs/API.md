# API

JSON over HTTP, same origin only. There is no CORS: browsers on other sites cannot call it, and any request carrying an `Origin` header for another site is refused with 403. Errors are `{"error": "<plain English>"}`.

## Make a video

`POST /api/jobs` with a JSON body (up to 700 KB):

| Field | Values |
|---|---|
| `link` (required) | GitHub repo link or public website link, up to 300 characters |
| `format` | `portrait` (default), `square`, `landscape` |
| `resolution` | `1080` (default), `720` |
| `style` | `cinematic`, `clean`, `minimal` |
| `music` | `calm`, `upbeat`, `off` |
| `voice` | `us-male`, `us-female`, `uk-male`, `uk-female`, `es`, `fr`, `de`, `hi` (not with `music: off`) |
| `length` | `standard`, `short` |
| `accent` | `#rrggbb` |
| `title`, `cta` | 1 to 40 letters, numbers, basic punctuation; cannot start with a symbol |
| `logo` | base64 of a PNG or JPEG up to 400 KB; checked by content, SVG refused |

Answers `202` with the job (`id`, `status`, `position`, …) and a `deleteToken` shown once. `400` bad input, `429` hourly limit, `503` queue full.

## Follow and fetch

- `GET /api/jobs/:id` — `status` is `queued`, `running`, `done` or `failed`; while running, `stage` is one of checking, reading, finding, exploring, planning, filming; when failed, `error` says why; when done, `files` lists the downloads and `story` the one-line description of each scene.
- `GET|HEAD /api/jobs/:id/files/:name` — `reel.mp4` (supports Range), `thumbnail.png`, `caption.txt`, `storyboard.json`, `story.txt`, `captions.srt`, `captions.vtt`, `narration.wav`. Only these names work.
- `DELETE /api/jobs/:id` — needs the signed-in owner's cookie or header `x-delete-token`. A running job cannot be deleted.

A job id is a 96-bit random value and acts as a private link: anyone who has it can view the video until it expires (default 24 hours). Do not share it if the video should stay private.

## Accounts

`POST /api/register` and `/api/login` with `{email, password}` (password 10+ characters), `POST /api/logout`, `GET /api/me`, `DELETE /api/me` (removes the account, sessions, videos and files), `GET /api/my/jobs`. The session is the `rr_session` cookie: HttpOnly, SameSite=Strict, Secure over https.

## Operations

- `GET /api/health` — `{ok, waiting, schema}`.
- `GET /api/metrics` — needs `Authorization: Bearer $METRICS_TOKEN`; 404 when no token is set.
