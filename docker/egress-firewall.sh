#!/bin/sh
# Network-level egress filter for the RepoReel container (docs/DEPLOY.md, section "Mandatory: egress filtering").
# Blocks everything the container starts toward private, loopback, link-local, cloud-metadata and other non-public IPv4 ranges, and toward
# the host itself, at the connection, whatever name or redirect or DNS answer led there. Public addresses stay reachable.
#
#   sudo docker network create --subnet 172.31.250.0/24 reporeel-net      # IPv6 must stay OFF on this network (Docker's default)
#   sudo docker/egress-firewall.sh 172.31.250.0/24
#   docker run --network reporeel-net ... reporeel
#
# The optional second argument is the network's IPv6 subnet; with it the same is done with ip6tables. Without it, IPv6 must be OFF on the network.
# Needs root, iptables and Docker's DOCKER-USER chain. Safe to run again. Remove with: docker/egress-firewall.sh --remove <subnet>
set -eu
REMOVE=0
if [ "${1:-}" = "--remove" ]; then REMOVE=1; shift; fi
SUBNET="${1:?usage: egress-firewall.sh [--remove] <container-subnet, e.g. 172.31.250.0/24> [<ipv6-subnet, e.g. fd00:250::/64>]}"
SUBNET6="${2:-}"
CHAIN=REPOREEL-EGRESS
# Not globally routable: "this network", private, shared address space, loopback, link-local (includes 169.254.169.254, the cloud metadata
# address), IETF protocol block, documentation ranges, 6to4 relay, benchmarking, multicast, reserved and broadcast.
BLOCK="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4"

iptables -D DOCKER-USER -s "$SUBNET" -j "$CHAIN" 2>/dev/null || true
iptables -D INPUT -s "$SUBNET" -m conntrack --ctstate NEW -j REJECT 2>/dev/null || true
iptables -F "$CHAIN" 2>/dev/null || true
iptables -X "$CHAIN" 2>/dev/null || true
CHAIN6=REPOREEL-EGRESS6
BLOCK6="::/128 ::1/128 ::ffff:0:0/96 64:ff9b::/96 100::/64 2001::/23 2001:db8::/32 2002::/16 3fff::/20 fc00::/7 fe80::/10 fec0::/10 ff00::/8"
if [ -n "$SUBNET6" ]; then
  ip6tables -D DOCKER-USER -s "$SUBNET6" -j "$CHAIN6" 2>/dev/null || true
  ip6tables -D INPUT -s "$SUBNET6" -m conntrack --ctstate NEW -j REJECT 2>/dev/null || true
  ip6tables -F "$CHAIN6" 2>/dev/null || true
  ip6tables -X "$CHAIN6" 2>/dev/null || true
fi
if [ "$REMOVE" = 1 ]; then echo "egress filter removed for $SUBNET"; exit 0; fi

iptables -N "$CHAIN"
iptables -A "$CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN   # answers to connections made TO the container (the reverse proxy)
for net in $BLOCK; do iptables -A "$CHAIN" -d "$net" -j REJECT; done
iptables -A "$CHAIN" -j RETURN
iptables -I DOCKER-USER -s "$SUBNET" -j "$CHAIN"
# The container must not start connections to the host machine either (its own addresses, the bridge gateway, services on localhost).
iptables -I INPUT -s "$SUBNET" -m conntrack --ctstate NEW -j REJECT
echo "egress filter active for $SUBNET: $(iptables -S "$CHAIN" | grep -c REJECT) blocked ranges, plus the host"
if [ -n "$SUBNET6" ]; then
  ip6tables -N "$CHAIN6"
  ip6tables -A "$CHAIN6" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  for net in $BLOCK6; do ip6tables -A "$CHAIN6" -d "$net" -j REJECT; done
  ip6tables -A "$CHAIN6" -j RETURN
  ip6tables -I DOCKER-USER -s "$SUBNET6" -j "$CHAIN6"
  ip6tables -I INPUT -s "$SUBNET6" -m conntrack --ctstate NEW -j REJECT
  echo "IPv6 egress filter active for $SUBNET6"
fi
