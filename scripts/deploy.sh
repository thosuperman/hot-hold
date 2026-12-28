#!/usr/bin/env bash
# Deploys the committed code and the local .env to the server. Restarting ends any call in progress.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST="${HOT_HOLD_HOST:-hothold.hayaix.tech}"
KEY="${HOT_HOLD_SSH_KEY:-$HOME/.ssh/hot-hold}"
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new "ubuntu@$HOST")
[ -f .env ] || { echo "Create .env first (copy .env.example)"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Commit your changes first"; exit 1; }
release="$(date -u +%Y%m%d%H%M%S)-$(git rev-parse --short HEAD)"

git archive --format=tar.gz HEAD | "${SSH[@]}" "mkdir -p /opt/hot-hold/releases/$release && tar -xz -C /opt/hot-hold/releases/$release"
# Settings travel over SSH only, and are readable only by root and the service.
{
  grep -vE '^(#|$|OPENAI_API_KEY=|NODE_ENV=|PORT=|PUBLIC_BASE_URL=|RUN_REPORT_DIR=|VALIDATE_TWILIO_SIGNATURE=|POC_API_ENABLED=)' .env
  printf 'NODE_ENV=production\nPORT=3000\nPUBLIC_BASE_URL=https://%s\nRUN_REPORT_DIR=/var/lib/hot-hold\nVALIDATE_TWILIO_SIGNATURE=true\nPOC_API_ENABLED=false\n' "$HOST"
} | "${SSH[@]}" "sudo install -m 640 -o root -g hothold /dev/stdin /etc/hot-hold/env"

"${SSH[@]}" "RELEASE=$release bash -s" <<'REMOTE'
set -euo pipefail
cd "/opt/hot-hold/releases/$RELEASE"
npm ci --no-audit --no-fund --loglevel=error
npm run build --silent
npm prune --omit=dev --no-audit --no-fund --loglevel=error
previous="$(readlink /opt/hot-hold/current || true)"
ln -sfn "$PWD" /opt/hot-hold/current
sudo install -m 644 deploy/hot-hold.service /etc/systemd/system/hot-hold.service
sudo install -m 644 deploy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl enable --quiet hot-hold
sudo systemctl restart hot-hold
sudo systemctl reload caddy
for _ in $(seq 20); do
  if curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1; then ok=1; break; fi
  sleep 0.5
done
if [ -z "${ok:-}" ]; then
  echo "The new release did not start:"; sudo journalctl -u hot-hold -n 20 --no-pager
  if [ -n "$previous" ]; then ln -sfn "$previous" /opt/hot-hold/current; sudo systemctl restart hot-hold; echo "Rolled back"; fi
  exit 1
fi
ls -1dt /opt/hot-hold/releases/* | tail -n +4 | xargs -r rm -rf
echo "Running $RELEASE"
REMOTE
