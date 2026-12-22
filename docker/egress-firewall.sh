#!/bin/sh
# Network-level egress filter for the RepoReel container (docs/DEPLOY.md, section "Mandatory: egress filtering").
# Blocks everything the container starts toward private, loopback, link-local, cloud-metadata and other non-public IPv4 ranges, and toward
# the host itself, at the connection, whatever name or redirect or DNS answer led there. Public addresses stay reachable.
#
#   sudo docker network create --subnet 172.31.250.0/24 reporeel-net      # IPv6 must stay OFF on this network (Docker's default)
#   sudo docker/egress-firewall.sh 172.31.250.0/24
#   docker run --network reporeel-net ... reporeel
#
# Needs root, iptables and Docker's DOCKER-USER chain. Safe to run again. Remove with: docker/egress-firewall.sh --remove <subnet>
set -eu
REMOVE=0
if [ "${1:-}" = "--remove" ]; then REMOVE=1; shift; fi
SUBNET="${1:?usage: egress-firewall.sh [--remove] <container-subnet, e.g. 172.31.250.0/24>}"
CHAIN=REPOREEL-EGRESS
# Not globally routable: "this network", private, shared address space, loopback, link-local (includes 169.254.169.254, the cloud metadata
# address), IETF protocol block, documentation ranges, 6to4 relay, benchmarking, multicast, reserved and broadcast.
BLOCK="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4"

iptables -D DOCKER-USER -s "$SUBNET" -j "$CHAIN" 2>/dev/null || true
iptables -D INPUT -s "$SUBNET" -m conntrack --ctstate NEW -j REJECT 2>/dev/null || true
iptables -F "$CHAIN" 2>/dev/null || true
iptables -X "$CHAIN" 2>/dev/null || true
if [ "$REMOVE" = 1 ]; then echo "egress filter removed for $SUBNET"; exit 0; fi

iptables -N "$CHAIN"
iptables -A "$CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN   # answers to connections made TO the container (the reverse proxy)
for net in $BLOCK; do iptables -A "$CHAIN" -d "$net" -j REJECT; done
iptables -A "$CHAIN" -j RETURN
iptables -I DOCKER-USER -s "$SUBNET" -j "$CHAIN"
# The container must not start connections to the host machine either (its own addresses, the bridge gateway, services on localhost).
iptables -I INPUT -s "$SUBNET" -m conntrack --ctstate NEW -j REJECT
echo "egress filter active for $SUBNET: $(iptables -S "$CHAIN" | grep -c REJECT) blocked ranges, plus the host"
