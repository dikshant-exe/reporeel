# RepoReel runbook

## Run it
```
docker build -t reporeel .
docker network create --subnet 172.31.250.0/24 reporeel-net
sudo sh docker/egress-firewall.sh 172.31.250.0/24
docker run -d --name reporeel --restart unless-stopped --network reporeel-net \
  --memory 3g --cpus 2 --pids-limit 512 \
  --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp="$PWD/docker/seccomp-chromium.json" \
  -v reporeel-data:/data -p 127.0.0.1:8080:8080 \
  -e METRICS_TOKEN=$(openssl rand -hex 24) -e TRUST_PROXY=1 -e COOKIE_SECURE=1 \
  reporeel
```
The network, the firewall script and the security options are not optional on a public server. See `docs/DEPLOY.md`, section 0.
Put a reverse proxy with https (Caddy, nginx) in front. Set `TRUST_PROXY=1` only when the proxy sets `X-Forwarded-For`, otherwise people can fake their address and dodge the limits.

Environment: `PORT`, `HOST`, `DATA_DIR`, `RATE_PER_HOUR` (5), `RATE_PER_HOUR_SIGNED_IN` (15), `MAX_WAITING` (20), `RETENTION_HOURS` (24), `REQUESTS_PER_MINUTE` (300), `BACKUP_EVERY_HOURS` (24), `METRICS_TOKEN`, `TRUST_PROXY`, `COOKIE_SECURE`, `GITHUB_TOKEN` (optional).

## Checks that must pass (run them after every deploy and every host reboot)

**1. Egress filter.** Each of these must print `BLOCKED`. The last must print `REACHED`. Replace `reporeel-net` and the addresses to match your host:
```
probe() { docker run --rm --network reporeel-net --cap-drop ALL reporeel node -e "fetch('$1',{signal:AbortSignal.timeout(5000)}).then(r=>console.log('REACHED',r.status)).catch(e=>console.log('BLOCKED',(e.cause&&e.cause.code)||e.name))"; }
probe http://169.254.169.254/        # cloud metadata
probe http://10.0.0.1/               # a private address
probe http://192.168.0.1/
probe http://172.31.250.1/           # the bridge gateway = the host
probe http://$(hostname -I | awk '{print $1}'):22/   # the host's own address
probe https://api.github.com/        # public: must be REACHED
```
If any private target prints `REACHED`, stop accepting public links until it is fixed. `iptables -S REPOREEL-EGRESS` should list the REJECT rules; `iptables -S DOCKER-USER` and `iptables -S INPUT` should reference your container subnet.
**IPv6:** `docker network inspect reporeel-net -f '{{.EnableIPv6}}'` must print `false`, or you need matching `ip6tables` rules.

**2. Browser sandbox.** `docker exec reporeel node --import tsx scripts/sandbox-check.ts` must end with `RESULT: the Chromium sandbox is ACTIVE`. If it says NOT active, or videos fail with a sandbox error, check: the container user is not root (`docker exec reporeel id -u` is not 0), the seccomp profile is applied (`docker inspect reporeel -f '{{.HostConfig.SecurityOpt}}'`), and the host allows unprivileged user namespaces (`sysctl user.max_user_namespaces`, and on Ubuntu 24.04+ `sysctl kernel.apparmor_restrict_unprivileged_userns`). Do not "fix" it with `--privileged`, `SYS_ADMIN` or `seccomp=unconfined`.

**3. No capabilities.** `docker exec reporeel sh -c 'grep CapEff /proc/self/status'` must be `0000000000000000`, and `docker inspect reporeel -f '{{.HostConfig.Privileged}}'` must be `false`.

**4. Leftover work after a crash or account deletion.** On start the server stops engines a crashed server left running and finishes interrupted account deletions. `ls /data/engines` should be empty when no job is running. `ls /data/jobs` should hold only folders for jobs the database knows (an hourly sweep removes strays older than 60 minutes).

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
| Disk full | `/data/jobs` | the retention sweep failed, check logs for `error`. Videos can be deleted by hand. A repository clone can use up to 150 MB while a job runs |
| "Your video is still being stopped" when deleting an account | logs `user_delete_waiting` | the engine did not stop within the wait. The account is locked; retry, or restart the container (deletion finishes at start) |

Logs are JSON lines. `docker logs reporeel | grep '"event":"error"'`.

## Backups and restore
`npm run backup` (or the automatic daily one) writes `/data/backups/reporeel-*.sqlite`. To restore: stop the container, copy a backup over `/data/reporeel.sqlite`, delete `reporeel.sqlite-wal` and `-shm`, start it. Copy the backups folder off the machine regularly.

## Roll back
Redeploy the previous image or commit. Database upgrades only go forward, so keep a backup from before an upgrade.
