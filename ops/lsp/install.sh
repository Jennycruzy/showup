#!/usr/bin/env bash
# Installs the test network LSP as a systemd service. Run as root.
#   ops/lsp/install.sh <private-keys-dir>
# The wallet key file is <private-keys-dir>/lsp.key. Nothing secret is printed.
set -euo pipefail
KEYS="${1:?private keys dir}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
BASE=/opt/showup/lsp

id showup >/dev/null 2>&1 || useradd --system --home-dir /opt/showup --shell /usr/sbin/nologin showup
install -d -m 755 /etc/showup
install -d -m 700 -o showup -g showup "$BASE" "$BASE/ckb"

# Wallet key: plain hex without the 0x prefix; the node encrypts it on first start.
if [ ! -s "$BASE/ckb/key" ]; then
  sed -e 's/^0x//' -e 's/[[:space:]]*$//' "$KEYS/lsp.key" > "$BASE/ckb/key"
  chown showup:showup "$BASE/ckb/key"; chmod 600 "$BASE/ckb/key"
fi

# Access key pair for the node's own API.
if [ ! -s "$KEYS/lsp-biscuit/biscuit-private.key" ]; then
  node "$ROOT/ops/biscuit.mjs" init "$KEYS/lsp-biscuit"
fi
install -m 600 -o showup -g showup "$KEYS/lsp-biscuit/biscuit-private.key" "$BASE/biscuit-private.key"
install -m 644 "$KEYS/lsp-biscuit/biscuit-public.key" "$BASE/biscuit-public.key"

# Password that protects the wallet key on disk.
if [ ! -s /etc/showup/lsp.env ]; then
  umask 077
  printf 'FIBER_SECRET_KEY_PASSWORD=%s\nRUST_LOG=info\n' "$(openssl rand -hex 24)" > /etc/showup/lsp.env
fi
chmod 600 /etc/showup/lsp.env

node "$HERE/render-config.mjs" /opt/showup/bin/config/testnet/config.yml "$BASE/biscuit-public.key" "$BASE/biscuit-private.key" > "$BASE/config.yml"
chown showup:showup "$BASE/config.yml"
chown -R showup:showup /opt/showup/bin 2>/dev/null || true

install -m 644 "$HERE/showup-lsp.service" /etc/systemd/system/showup-lsp.service
systemctl daemon-reload
systemctl enable showup-lsp.service
systemctl restart showup-lsp.service
echo "showup-lsp installed"
