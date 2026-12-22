# Container security profile

`seccomp-chromium.json` is the seccomp profile RepoReel's container runs with. It exists for one reason: Chromium's sandbox
needs to create user and process namespaces (`clone`/`unshare`), which Docker's default profile only allows to containers that have
`CAP_SYS_ADMIN`. The alternative is to turn the Chromium sandbox off, which RepoReel never does.

What it is: Docker allows everything by default and this profile **denies** the system calls Docker's own default profile withholds
from ordinary containers (mounting, `ptrace`, `bpf`, kernel modules, `keyctl`, `perf_event_open`, `userfaultfd`, `io_uring`, clock and
swap control, namespace joining with `setns`, ...). It then allows `clone` and `unshare` with namespace flags.

What it is not: Docker's default profile is an allowlist and is stricter. This profile is a denylist, so a system call that exists in
the kernel and is on neither list is allowed. It was written for this project, not copied from Docker, and has not been audited by a
third party. The Chromium sandbox, a non-root user, `--cap-drop ALL` and `no-new-privileges` are the other layers; none of them replaces
the network egress filtering that DEPLOY.md requires.

Run it like this (the same flags the Docker workflow uses):

    docker run --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp=docker/seccomp-chromium.json \
      --read-only --tmpfs /tmp --tmpfs /home/pwuser/.cache -v rrdata:/data -p 8080:8080 reporeel

Never add `--privileged`, `--cap-add SYS_ADMIN` or `--security-opt seccomp=unconfined` to make Chromium start.
