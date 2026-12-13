#!/usr/bin/env bash
# Installs the SHOWUP server as a systemd service. Run as root after ops/lsp/install.sh.
#   ops/server/install.sh <private-keys-dir>
# Copies the code to /opt/showup/app, writes /etc/showup/server.env from the private keys folder.
# Nothing secret is printed.
set -euo pipefail
KEYS="${1:?private keys dir}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
APP=/opt/showup/app

id showup >/dev/null 2>&1 || useradd --system --home-dir /opt/showup --shell /usr/sbin/nologin showup
install -d -m 755 "$APP"
rsync -a --delete --exclude node_modules --exclude .git --exclude '*.env' "$ROOT/" "$APP/"
(cd "$APP" && pnpm install --frozen-lockfile --prod=false >/dev/null)
(cd "$APP" && pnpm --filter @showup/web build >/dev/null 2>&1) || { echo "the web app did not build" >&2; exit 1; }
[ -s "$APP/apps/web/dist/app/index.html" ] || { echo "the web app has no app page" >&2; exit 1; }

install -d -m 700 -o showup -g showup /opt/showup/data
install -d -m 700 -o showup -g showup /opt/showup/keys
install -m 600 -o showup -g showup "$KEYS/faucet.key" /opt/showup/keys/faucet.key
# The key that writes the host record cells to the chain: made once, and a copy stays in the private keys folder.
[ -s "$KEYS/record.key" ] || (umask 077; echo "0x$(openssl rand -hex 32)" > "$KEYS/record.key")
install -m 600 -o showup -g showup "$KEYS/record.key" /opt/showup/keys/record.key

if [ ! -s /etc/showup/server.env ]; then
  umask 077
  {
    echo "PORT=8080"
    echo "HOST=127.0.0.1"
    echo "PUBLIC_BASE_URL=https://showup.38-49-216-59.sslip.io"
    echo "LSP_BISCUIT=$(cat "$KEYS/lsp-biscuit/operator.token")"
    echo "FAUCET_KEY_FILE=/opt/showup/keys/faucet.key"
    echo "WEB_DIR=/opt/showup/app/apps/web/dist"
    echo "DB_PATH=/opt/showup/data/showup.db"
    echo "DATA_DIR=/opt/showup/data"
    echo "DATA_PASSWORD=$(openssl rand -hex 24)"
  } > /etc/showup/server.env
fi
grep -q "^RECORD_KEY_FILE=" /etc/showup/server.env || echo "RECORD_KEY_FILE=/opt/showup/keys/record.key" >> /etc/showup/server.env
# The engine's keys are made once. A copy goes to the private keys folder: without ENGINE_SECRET_KEY the held secrets cannot be opened.
umask 077
for name in ENGINE_SECRET_KEY ENGINE_SIGN_KEY; do
  grep -q "^$name=" /etc/showup/server.env || echo "$name=$(openssl rand -hex 32)" >> /etc/showup/server.env
done
grep -q "^ADMIN_KEY=" /etc/showup/server.env || echo "ADMIN_KEY=$(openssl rand -hex 24)" >> /etc/showup/server.env
# The access token is renewed on every install, so a wider read right reaches the running server.
sed -i "/^LSP_BISCUIT=/d" /etc/showup/server.env
echo "LSP_BISCUIT=$(cat "$KEYS/lsp-biscuit/operator.token")" >> /etc/showup/server.env
install -m 600 /etc/showup/server.env "$KEYS/server.env.backup"
chown root:showup /etc/showup/server.env
chmod 640 /etc/showup/server.env

chown -R showup:showup "$APP"
install -m 644 "$HERE/showup-server.service" /etc/systemd/system/showup-server.service
systemctl daemon-reload
systemctl enable showup-server.service
systemctl restart showup-server.service
echo "showup-server installed"

# Ask the hosted site what a visitor would ask. The server and the keeper need a few seconds to come up, so ask again for a minute.
SITE="$(grep ^PUBLIC_BASE_URL= /etc/showup/server.env | cut -d= -f2-)"
for _ in $(seq 1 20); do
  if node "$ROOT/scripts/smoke-live.mjs" "$SITE" >/tmp/showup-smoke.txt 2>&1; then cat /tmp/showup-smoke.txt; exit 0; fi
  sleep 3
done
cat /tmp/showup-smoke.txt
exit 1
