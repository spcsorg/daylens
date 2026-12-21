#!/usr/bin/env bash
set -euo pipefail

edition=${1:?Pass personal or enterprise}
[[ "$edition" = personal || "$edition" = enterprise ]]
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
printf 'nameserver 192.0.2.53\noptions timeout:1 attempts:1\n' > "$scratch/resolv.conf"
printf '127.0.0.1 localhost\n::1 localhost\n127.0.0.2 clerk.daylens.test\n' > "$scratch/hosts"
sed -E 's/^hosts:.*/hosts: files dns/' /etc/nsswitch.conf > "$scratch/nsswitch.conf"
if [[ "$edition" = enterprise ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=clerk.daylens.test' \
    -addext 'subjectAltName=DNS:clerk.daylens.test' -keyout "$scratch/key.pem" -out "$scratch/cert.pem" 2>/dev/null
fi
touch "$scratch/network"

# No host network interfaces (including loopback services) are visible. Keep failed connections in the trace.
status=0
sudo -n unshare --net --mount --pid --mount-proc --fork --kill-child \
  bash -s -- "$scratch" "$(id -un)" "$(command -v node)" "$edition" "${CI:-}" <<'INSIDE' || status=$?
set -euo pipefail
scratch=$1
ip link set lo up
resolver=$(readlink -f /etc/resolv.conf)
# Hide host desktop and resolver services that can be reached over Unix sockets.
mount -t tmpfs -o mode=755 tmpfs /run
if [[ "$resolver" = /run/* ]]; then
  mkdir -p "$(dirname "$resolver")"
  touch "$resolver"
fi
mount --bind "$scratch/hosts" /etc/hosts
mount --bind "$scratch/resolv.conf" "$resolver"
mount --bind "$scratch/nsswitch.conf" /etc/nsswitch.conf
sysctl -qw net.ipv4.ip_unprivileged_port_start=0
cert=
if [[ "$4" = enterprise ]]; then cert="$scratch/cert.pem"; fi
timeout 150s strace -f -qq -v -s 0 -e signal=none -e trace=connect,sendto,sendmsg,sendmmsg \
  -o "$scratch/network" -u "$2" /usr/bin/env -i \
  PATH="$(dirname "$3"):/usr/bin:/bin" CI="$5" USER="$2" HOME="$scratch" \
  DAYLENS_NO_AI_EDITION="$4" DAYLENS_NO_AI_FIXTURES="$scratch" NODE_EXTRA_CA_CERTS="$cert" \
  xvfb-run -a -s '-screen 0 3200x2000x24' "$3" node_modules/@playwright/test/cli.js test \
  --config e2e/playwright.config.ts no-ai-network.spec.ts --output "build/no-ai-$4"
INSIDE

node e2e/no-ai-trace.ts "$scratch/network" "$edition"
exit "$status"
