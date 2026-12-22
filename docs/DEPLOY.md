# Putting RepoReel on the internet

RepoReel is one container: the website, the queue and the video engine. It needs a host that can run Docker, about 3 GB of memory for one video at a time, 2 CPUs, and a folder that survives restarts for the database and finished videos.

**What was tested (the `Docker image` workflow on GitHub):** the image builds; it starts as a non-root user with all capabilities dropped, `no-new-privileges`, the seccomp profile, a read-only disk and memory and process limits; the Chromium sandbox is verified active from the running browser processes; the server refuses to start with the sandbox off; the egress firewall script blocks a container from the host and private ranges and still lets it reach a public site; and a real video is made through the container's API.
**What was not tested:** any real production host, your cloud's metadata service, IPv6 egress, TLS, the reverse proxy below, running for days, or many people at once. Treat the steps below as a starting point and check each one.

## 0. Read this first: three things are mandatory

RepoReel opens strangers' websites and clones strangers' repositories in a real browser. A public deployment is **not safe** unless all three of these are in place. Each one is a deployment setting, not something the code can guarantee for you.

1. **Egress filtering at the network.** The container must not be able to start a connection to private, loopback, link-local, cloud-metadata or other non-public addresses, or to the host. See section "Mandatory: egress filtering" below. Without it, a hostile page that gets past RepoReel's own checks could reach your internal network.
2. **The Chromium sandbox on, as a non-root user.** The image runs as `pwuser` (not root) and RepoReel refuses to start when the sandbox is switched off in production. The container must be started with the seccomp profile in `docker/seccomp-chromium.json` so Chromium can create the namespaces its sandbox needs. Never use `--privileged`, `--cap-add SYS_ADMIN` or `--security-opt seccomp=unconfined` to make the browser start.
3. **No secrets next to the container that it does not need.** Give it only `GITHUB_TOKEN` (optional) and `METRICS_TOKEN`; mount only the data volume.

If you cannot do 1 and 2, run RepoReel only for people you trust (yourself), not for the public.

## 1. Run the container

Create a dedicated network first (IPv6 stays off, which is Docker's default), apply the egress filter to it, and start the container on it with the security options:

```sh
docker build -t reporeel .
docker network create --subnet 172.31.250.0/24 reporeel-net
sudo sh docker/egress-firewall.sh 172.31.250.0/24

docker run -d --name reporeel --restart unless-stopped --network reporeel-net \
  --user pwuser --read-only --tmpfs /tmp --tmpfs /home/pwuser/.cache --memory 3g --cpus 2 --pids-limit 512 \
  --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp="$PWD/docker/seccomp-chromium.json" \
  -v reporeel-data:/data -e DATA_DIR=/data \
  -e PUBLIC_URL=https://your.domain -e COOKIE_SECURE=1 -e TRUST_PROXY=1 \
  -e METRICS_TOKEN="$(openssl rand -hex 24)" \
  -p 127.0.0.1:8080:8080 reporeel
```

Set `GITHUB_TOKEN` (a token with no permissions, read-only on public data) if you expect many repository links; without it GitHub limits lookups to 60 an hour.

The firewall rules do not survive a reboot of the host unless you save them (for example with `iptables-persistent`) or run the script from a systemd unit before Docker starts containers. Check them after every reboot (RUNBOOK, "Checks that must pass").

### Mandatory: egress filtering

**What it must do.** From inside the container, a connection to any of these must fail at the network, whatever name, redirect, or DNS answer led there:

| Blocked | Why |
|---|---|
| `127.0.0.0/8`, `::1` | loopback: the host's own services |
| `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `fc00::/7` | private and shared address space, internal networks |
| `169.254.0.0/16` (includes `169.254.169.254`), `fe80::/10` | link-local and the cloud metadata service (instance credentials) |
| `0.0.0.0/8`, `192.0.0.0/24`, `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `192.88.99.0/24`, `240.0.0.0/4`, `224.0.0.0/4`, `ff00::/8`, `2001:db8::/32`, `64:ff9b::/96`, `2002::/16` | special-use, documentation, multicast, reserved, and IPv6 forms that embed an IPv4 address |
| the host machine itself (its addresses, the bridge gateway) | services on the host |

**Why a firewall and not just RepoReel's own check.** RepoReel checks addresses in two places: before a link is accepted, and in a small connection-checking proxy that every browser request goes through (it looks a name up once, refuses unless every answer is a public address, and connects to the exact address it checked, so there is no second lookup to trick). Those are real, tested layers (see `docs/HARDENING.md`). But they are application code written for this project, not a mature, independently audited proxy, and a browser exploit can bypass an application setting. Only a rule enforced by the kernel outside the container holds when the application does not. RepoReel does not claim that an application-level DNS check alone prevents DNS rebinding; the proxy removes the second lookup for every request that goes through it, and the firewall covers anything that does not.

**How.** `docker/egress-firewall.sh <container-subnet>` installs these rules with `iptables` in Docker's `DOCKER-USER` chain (traffic the container sends elsewhere) and `INPUT` (traffic to the host). It lets answers to inbound connections through, so your reverse proxy keeps working. The Docker workflow runs it on a GitHub runner and checks that a container on the network can reach a listener on the host *before* the rules and cannot *after*, and still reaches a public site. That proves the script on that runner. It does not prove your host: your firewall (nftables, cloud security groups, a different Docker setup) needs its own check. Use the commands in `docs/RUNBOOK.md`.

**IPv6.** The supported default is IPv6 off on the container network (then there is no IPv6 egress to filter). If you turn it on, pass the network's IPv6 subnet as the second argument (`sudo sh docker/egress-firewall.sh 172.31.250.0/24 fd00:250::/64`) so the same blocks are applied with `ip6tables`. The IPv6 part of the script has **not** been tested against a live IPv6 container network; RepoReel's own proxy does refuse every private, loopback, mapped and 6to4 IPv6 address (tested), but the kernel rule for IPv6 is unverified until you run the RUNBOOK probes with an IPv6 target on your host.

**An equivalent mechanism is fine** (a cloud security group on the instance that denies all private and metadata destinations, a network namespace with no route to them, a locked-down VM subnet) **if you have verified it** with the checks in the RUNBOOK. "Probably blocked" is not verified.

### The local exception

To make a video of a repository that has no website, RepoReel serves its files from a small local server and lets the browser load them. That exception is exact: one address and one port, registered for that single job (for example `127.0.0.1:41873`), and removed when the job ends. Every other loopback port stays blocked, the name `localhost` is never an exception, and a page on that origin cannot reach any other local port. It only matters inside the container's own network namespace; the egress filter above is about the host and the outside.

### Browser sandbox requirements

- The image runs as `pwuser` (uid not 0). Chromium will not sandbox itself as root, and RepoReel exits with an error at start if `NODE_ENV=production` and `REPOREEL_UNSANDBOXED_DEV=1`. That variable exists only for development machines and CI test runners, and prints a warning.
- Chromium's sandbox needs unprivileged user namespaces. The host kernel must allow them (`sysctl user.max_user_namespaces` above 0; on Ubuntu 24.04 and later also `kernel.apparmor_restrict_unprivileged_userns` may need to be 0 or the container needs an AppArmor profile that allows `userns`). If the sandbox cannot start, the video fails with an error; it never falls back to no sandbox.
- `docker/seccomp-chromium.json` allows what the sandbox needs (`clone`, `unshare` with namespace flags) and denies the system calls Docker withholds from ordinary containers (mount, `ptrace`, `bpf`, kernel modules, `keyctl`, `io_uring`, and others). It is a denylist written for this project, which is weaker than Docker's own default allowlist profile; read `docker/README.md` for what that means.
- The container runs with all capabilities dropped, `no-new-privileges`, a read-only root filesystem and memory, CPU and process limits. Not privileged. No host folder is mounted except the data volume.
- Verify it on your host: `docker exec reporeel node --import tsx scripts/sandbox-check.ts` must print `RESULT: the Chromium sandbox is ACTIVE`. It reads the real browser processes and checks that the renderer has a seccomp filter, `no-new-privs` and its own user namespace.

### Which secret goes where

| Process | Gets | Why |
|---|---|---|
| web server and worker (Node) | `METRICS_TOKEN`, `GITHUB_TOKEN`, settings | serves the API and runs the queue |
| video engine (a child process per job) | `GITHUB_TOKEN`, `PATH`, `HOME`, a few non-secret settings | reads repositories from GitHub |
| Chromium (started by the engine) | `PATH`, `HOME`, `LANG`, `TZ`, `PLAYWRIGHT_BROWSERS_PATH`, font and temp folder variables. **No tokens, no secrets.** | renders pages |

## 2. Put HTTPS in front

Run a reverse proxy on the same machine that holds the certificate. With Caddy the whole file is:

```
your.domain {
  reverse_proxy 127.0.0.1:8080
}
```

HSTS (`Strict-Transport-Security`) is deliberately **not** sent by RepoReel: it only means something over HTTPS, and RepoReel itself speaks plain HTTP behind the proxy. Add it in the proxy once your site works over HTTPS (Caddy sends it for sites it terminates TLS for by default; with nginx add `add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;`). Do not turn it on before you are sure every part of the site works over HTTPS, because browsers will remember it.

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
- Repository limits (set in code, `src/repo.ts` and `src/fsguard.ts`): a repository is cloned shallow (one commit, one branch, no tags, no submodules, no hooks), the clone stops after 90 seconds or 150 MB, and a repository with more than 20,000 files, a file over 40 MB, folders nested deeper than 30 levels, any symbolic link or any special file is refused with a plain-English message. A clone that fails is deleted. Make sure `/data` has room: one job at a time can hold up to about 150 MB for the clone plus the video.
- Job folders that no database row owns (left behind by a crash or a deleted account) are removed by an hourly sweep once they are over 60 minutes old.
