# Putting RepoReel on the internet

RepoReel is one container: the website, the queue and the video engine. It needs a host that can run Docker, about 3 GB of memory for one video at a time, 2 CPUs, and a folder that survives restarts for the database and finished videos.

**What was tested:** the image builds on GitHub, starts read-only with those limits, serves the site and makes a real video through its API (the `Docker image` workflow).
**What was not tested:** any real host, TLS, the reverse proxy below, running for days, or many people at once. Treat the steps below as a starting point and check each one.

## 1. Run the container

```sh
docker build -t reporeel .
docker run -d --name reporeel --restart unless-stopped \
  --read-only --tmpfs /tmp --tmpfs /home/pwuser/.cache --memory 3g --cpus 2 --pids-limit 512 \
  -v reporeel-data:/data -e DATA_DIR=/data \
  -e PUBLIC_URL=https://your.domain -e COOKIE_SECURE=1 -e TRUST_PROXY=1 \
  -e METRICS_TOKEN="$(openssl rand -hex 24)" \
  -p 127.0.0.1:8080:8080 reporeel
```

Set `GITHUB_TOKEN` (a token with no permissions, read-only on public data) if you expect many repository links; without it GitHub limits lookups to 60 an hour.

## 2. Put HTTPS in front

Run a reverse proxy on the same machine that holds the certificate. With Caddy the whole file is:

```
your.domain {
  reverse_proxy 127.0.0.1:8080
}
```

`TRUST_PROXY=1` makes RepoReel read the visitor's address from the proxy, which it needs for fair rate limits. Only set it when the proxy is really in front, or visitors can fake their address.

## 3. Check it

- `https://your.domain/api/health` says `ok`.
- Make a video from a small public site.
- `https://your.domain/sitemap.xml` lists your pages.
- `curl -H "authorization: Bearer $METRICS_TOKEN" https://your.domain/api/metrics` returns counters.

## 4. Keep it healthy

- Backups: a copy of the database is made daily in `/data/backups`, the newest 7 kept. Copy that folder off the machine; a backup on the same disk does not survive the disk.
- Updates: pull, rebuild, restart. The database upgrades itself with numbered migrations. Dependabot opens pull requests for packages.
- Logs are JSON lines on standard output (`docker logs reporeel`). They were designed not to hold passwords or cookies, but that has not been audited line by line.
- See `docs/RUNBOOK.md` for what to do when something breaks.

## Before you invite the public

- Have a lawyer read `/terms` and `/privacy`; they are drafts.
- There is no email sending, so no email verification and no password reset yet.
- Rate limits live in memory, so run one copy of the container, not several behind a balancer.
- Decide who answers if someone reports a video made from their site.
