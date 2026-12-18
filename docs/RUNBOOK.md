# RepoReel runbook

## Run it
```
docker build -t reporeel .
docker run -d --name reporeel --restart unless-stopped \
  --memory 3g --cpus 2 --pids-limit 512 \
  -v reporeel-data:/data -p 127.0.0.1:8080:8080 \
  -e METRICS_TOKEN=$(openssl rand -hex 24) -e TRUST_PROXY=1 -e COOKIE_SECURE=1 \
  reporeel
```
Put a reverse proxy with https (Caddy, nginx) in front. Set `TRUST_PROXY=1` only when the proxy sets `X-Forwarded-For`, otherwise people can fake their address and dodge the limits.

Environment: `PORT`, `HOST`, `DATA_DIR`, `RATE_PER_HOUR` (5), `RATE_PER_HOUR_SIGNED_IN` (15), `MAX_WAITING` (20), `RETENTION_HOURS` (24), `REQUESTS_PER_MINUTE` (300), `BACKUP_EVERY_HOURS` (24), `METRICS_TOKEN`, `TRUST_PROXY`, `COOKIE_SECURE`, `GITHUB_TOKEN` (optional).

Network safety: run the container on a network that cannot reach your private ranges or cloud metadata address (169.254.169.254). RepoReel blocks them in software too, but two layers are better than one.

## Is it healthy?
- `GET /api/health` returns `{"ok":true}`.
- `GET /api/metrics` with `Authorization: Bearer $METRICS_TOKEN`: `queued`, `running`, `failed`, `oldestWaitingSeconds` (should stay near 0), `avgSeconds` (a video takes 1 to 5 minutes), `errors500` (should be 0).

## Something is wrong
| Symptom | Look at | Likely cause |
|---|---|---|
| Jobs stay queued | `docker logs`, `running` in metrics | the worker is busy with a long job (12 minute cap) or the process restarted |
| Many failed jobs with "no moments" | the job's `story.txt` via the API | the sites need a login or only react to dragging, which is expected |
| "ffmpeg is not installed" or "voice engine" errors | the image | you ran outside the Docker image without `apt install ffmpeg espeak-ng` |
| 429 for everyone | `TRUST_PROXY` | all visitors look like one address because the proxy address is being used |
| Disk full | `/data/jobs` | the 24 hour sweep failed, check logs for `error`. Videos can be deleted by hand |

Logs are JSON lines. `docker logs reporeel | grep '"event":"error"'`.

## Backups and restore
`npm run backup` (or the automatic daily one) writes `/data/backups/reporeel-*.sqlite`. To restore: stop the container, copy a backup over `/data/reporeel.sqlite`, delete `reporeel.sqlite-wal` and `-shm`, start it. Copy the backups folder off the machine regularly.

## Roll back
Redeploy the previous image or commit. Database upgrades only go forward, so keep a backup from before an upgrade.
