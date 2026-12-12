#!/usr/bin/env bash
# Puts the SHOWUP site in front of the services. Run as root. Touches only the SHOWUP site files.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DOMAIN=showup.38-49-216-59.sslip.io
install -d -m 755 /var/www/showup
if [ ! -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
  install -m 644 "$HERE/showup.http.conf" /etc/nginx/sites-available/showup
  ln -sf /etc/nginx/sites-available/showup /etc/nginx/sites-enabled/showup
  nginx -t
  systemctl reload nginx
  certbot certonly --webroot -w /var/www/showup -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email
fi
install -m 644 "$HERE/showup.conf" /etc/nginx/sites-available/showup
ln -sf /etc/nginx/sites-available/showup /etc/nginx/sites-enabled/showup
nginx -t
systemctl reload nginx
echo "site installed"
