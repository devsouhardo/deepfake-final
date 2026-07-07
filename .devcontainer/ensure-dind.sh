#!/usr/bin/env bash
# Self-heal docker-in-docker: on hosts whose kernel lacks legacy iptables NAT
# modules (e.g. Arch), dockerd fails to start — switch it to the nftables
# firewall backend and restart. No-op when docker already works.
set -uo pipefail

if docker info >/dev/null 2>&1; then
  exit 0
fi

echo "docker daemon not running — retrying with nftables firewall backend..."
sudo mkdir -p /etc/docker
echo '{"firewall-backend":"nftables"}' | sudo tee /etc/docker/daemon.json >/dev/null
sudo pkill dockerd 2>/dev/null || true
sleep 2
sudo bash /usr/local/share/docker-init.sh >/dev/null 2>&1 || true

for _ in $(seq 1 20); do
  if docker info >/dev/null 2>&1; then
    echo "docker-in-docker ready."
    exit 0
  fi
  sleep 1
done

echo "warning: docker-in-docker still unavailable; Redis/compose workflows won't work in this container." >&2
exit 0
