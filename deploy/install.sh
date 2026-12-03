#!/usr/bin/env bash
# Install MainBareng di VPS Ubuntu/Debian — jalankan sebagai root, dari DALAM folder app
# (mis. /opt/mainbareng setelah di-rsync dari Mac).
#   sudo bash deploy/install.sh mainbareng.contoh.id
# Domain boleh dikosongkan: kalau kosong, nginx hanya listen di IP (tanpa HTTPS).
set -euo pipefail

DOMAIN="${1:-}"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_MAJOR=20

if [ "$(id -u)" -ne 0 ]; then echo "Jalankan sebagai root (sudo)."; exit 1; fi
if [ ! -f "$APP_DIR/server.js" ]; then echo "server.js tidak ketemu di $APP_DIR"; exit 1; fi

echo "== Node $NODE_MAJOR =="
if ! command -v node >/dev/null || ! node -v | grep -q "^v$NODE_MAJOR"; then
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg
  mkdir -p /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_$NODE_MAJOR.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -y && apt-get install -y nodejs
fi
node -v; npm -v

echo "== Dependensi app =="
cd "$APP_DIR"
npm ci --omit=dev

echo "== systemd =="
cp deploy/mainbareng.service /etc/systemd/system/mainbareng.service
sed -i "s|/opt/mainbareng|$APP_DIR|g" /etc/systemd/system/mainbareng.service
systemctl daemon-reload
systemctl enable --now mainbareng
sleep 1
systemctl status mainbareng --no-pager | head -n 15
curl -sf http://127.0.0.1:3100/api/health && echo " <- health OK (port 3100)"

if [ -n "$DOMAIN" ]; then
  echo "== nginx + HTTPS ($DOMAIN) =="
  apt-get install -y nginx certbot python3-certbot-nginx
  sed "s/___DOMAIN___/$DOMAIN/g" deploy/nginx-mainbareng.conf > "/etc/nginx/sites-available/mainbareng"
  ln -sf /etc/nginx/sites-available/mainbareng /etc/nginx/sites-enabled/mainbareng
  nginx -t && systemctl reload nginx
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect || echo "WARN: certbot gagal — cek DNS $DOMAIN sudah mengarah ke VPS ini, lalu jalankan: certbot --nginx -d $DOMAIN"
  echo "Selesai: https://$DOMAIN"
else
  echo "Selesai (tanpa domain): http://IP-VPS:3100 — pasang nginx + domain bila mau HTTPS."
  echo "Template nginx ada di deploy/nginx-mainbareng.conf (ganti ___DOMAIN___)."
fi
