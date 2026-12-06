#!/usr/bin/env bash
# Give NEXUS a secure https:// address (free), using Caddy and a free sslip.io name for this server's IP.
# Keeps other sites in /etc/caddy/Caddyfile (e.g. narrative-radar) unchanged. Safe to run again.
# Optional: DOMAIN=nexus.example.com bash https.sh   (point the domain's A record to this server first)
set -euo pipefail
APP=/opt/nexus/repo/nexus-ai
SITE=/etc/caddy/nexus.caddy
say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mSTOPPED: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run this as root."
[ -f "$APP/.env" ] || die "NEXUS is not installed yet. Run the installer first."
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

say "Step 1/5: Making sure Caddy (free HTTPS web server) is installed"
if ! command -v caddy >/dev/null; then
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg >/dev/null
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi
touch /etc/caddy/Caddyfile

say "Step 2/5: Choosing the secure address"
IP=$(hostname -I | awk '{print $1}')
HOST="${DOMAIN:-nexus.${IP//./-}.sslip.io}"
echo "Address: https://$HOST"

say "Step 3/5: Adding NEXUS to Caddy (other sites are kept)"
cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-nexus
cat > "$SITE" <<SITECONF
$HOST {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
SITECONF
grep -qxF "import $SITE" /etc/caddy/Caddyfile || printf '\nimport %s\n' "$SITE" >> /etc/caddy/Caddyfile
if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
  cp /etc/caddy/Caddyfile.before-nexus /etc/caddy/Caddyfile; rm -f "$SITE"
  die "Caddy rejected the new settings; nothing was changed. Send a screenshot of: caddy validate --config /etc/caddy/Caddyfile"
fi
systemctl enable -q caddy
systemctl reload caddy 2>/dev/null || systemctl restart caddy

say "Step 4/5: Switching NEXUS to the secure address"
sed -i "s#^APP_URL=.*#APP_URL=https://$HOST#" "$APP/.env"
sed -i 's#HOSTNAME=0.0.0.0#HOSTNAME=127.0.0.1#' /etc/systemd/system/nexus-ai.service
systemctl daemon-reload && systemctl restart nexus-ai
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
  ufw delete allow 3000/tcp >/dev/null 2>&1 || true   # the insecure http://IP:3000 address is closed
fi

say "Step 5/5: Waiting for the security certificate (up to 2 minutes)"
ok=""
for _ in $(seq 1 40); do
  if curl -fs --max-time 5 "https://$HOST/api/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 3
done
[ -n "$ok" ] || die "HTTPS is not ready yet. Wait 2 minutes and open https://$HOST . If it still fails, send a screenshot of: journalctl -u caddy -n 30 --no-pager"

printf '\n\033[1;32mDONE! NEXUS is now secure.\033[0m\nNew address (bookmark it):  https://%s\nThe old http://%s:3000 address no longer works. Log in again at the new address.\n\n' "$HOST" "$IP"
