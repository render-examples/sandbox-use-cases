#!/usr/bin/env bash
# Everything that goes into the warm snapshot. Runs once per snapshot key, inside the sandbox, from
# the project folder. Safe to run again: each step checks before it acts.
#
# Never put secrets here. A runtime snapshot captures memory and disk, so anything this script sees
# is restored into every test sandbox. Pass secrets as `env` when the test sandbox is created.
set -euo pipefail

# Root, or a user with sudo.
SUDO=""
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; fi
export DEBIAN_FRONTEND=noninteractive

step() { printf '\n== %s\n' "$*"; }

step "system packages"
if ! command -v make >/dev/null || ! command -v curl >/dev/null || ! command -v git >/dev/null; then
  $SUDO apt-get update -qq
  $SUDO apt-get install -y -qq make curl ca-certificates git >/dev/null
fi

step "docker"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | $SUDO sh
fi
if ! $SUDO docker info >/dev/null 2>&1; then
  # Sandboxes may not run systemd, so fall back to starting dockerd directly.
  $SUDO systemctl start docker 2>/dev/null || $SUDO sh -c 'nohup dockerd >/var/log/dockerd.log 2>&1 &'
  for _ in $(seq 30); do $SUDO docker info >/dev/null 2>&1 && break; sleep 1; done
fi
$SUDO docker info --format 'docker {{.ServerVersion}}'

step "postgres (compose.yaml)"
$SUDO docker compose pull --quiet
$SUDO docker compose up -d --wait

step "node"
if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' 2>/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | $SUDO bash - >/dev/null
  $SUDO apt-get install -y -qq nodejs >/dev/null
fi
node --version

step "npm ci"
npm ci --no-audit --no-fund

step "playwright chromium"
npx playwright install --with-deps chromium

step "migrations"
npm run migrate
