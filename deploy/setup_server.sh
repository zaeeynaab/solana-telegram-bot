#!/usr/bin/env bash
# Narrative Radar: one-command setup for a fresh Ubuntu 22.04 / 24.04 server (512 MB RAM is enough).
#
#   curl -fsSL https://raw.githubusercontent.com/zaeeynaab/solana-telegram-bot/claude/narrative-radar-solana-jsc1hg/deploy/setup_server.sh | sudo bash
#
# What it does:
#   * installs Python, git and Caddy (web server with automatic HTTPS)
#   * downloads Narrative Radar to /opt/narrative-radar and builds it
#   * asks for your CORESIGHT key, Telegram token/chat id and a dashboard password
#   * runs the app as a background service that restarts on failure and after reboots
#   * serves the dashboard at https://<server-ip>.sslip.io behind your password
# Safe to run again: it updates the code and keeps your settings and data.
set -euo pipefail

REPO="https://github.com/zaeeynaab/solana-telegram-bot.git"
BRANCH="${NR_BRANCH:-claude/narrative-radar-solana-jsc1hg}"
APP_DIR="/opt/narrative-radar"
APP_USER="narrative"
ENV_FILE="$APP_DIR/backend/.env"

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
ask() { # ask VAR "prompt" [secret]
  local __v=""
  while [ -z "$__v" ]; do
    if [ "${3:-}" = "secret" ]; then read -r -s -p "$2: " __v </dev/tty; echo; else read -r -p "$2: " __v </dev/tty; fi
  done
  printf -v "$1" '%s' "$__v"
}

[ "$(id -u)" -eq 0 ] || die "Run as root (put 'sudo' before 'bash')."
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || die "This script supports Ubuntu only (found: ${ID:-unknown})."

say "Installing system packages (a few minutes)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq python3 python3-venv python3-pip git curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https ufw >/dev/null


if ! command -v caddy >/dev/null; then
  say "Installing Caddy (HTTPS web server)"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi

# Add 1 GB swap once as a safety margin on small (512 MB / 1 GB) servers.
if [ "$(swapon --show | wc -l)" -eq 0 ] && [ ! -f /swapfile ]; then
  say "Adding 1 GB swap"
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "/home/$APP_USER" --shell /usr/sbin/nologin "$APP_USER"

say "Downloading Narrative Radar"
git config --global --add safe.directory "$APP_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch -q origin "$BRANCH" && git -C "$APP_DIR" checkout -q -B "$BRANCH" FETCH_HEAD
else
  git clone -q -b "$BRANCH" "$REPO" "$APP_DIR"
fi

if [ ! -f "$ENV_FILE" ]; then
  say "Your settings (typed secrets are hidden and stay on this server only)"
  ask CS_KEY "CORESIGHT API key" secret
  ask TG_TOKEN "Telegram bot token" secret
  ask TG_CHAT "Telegram chat id"
  cat > "$ENV_FILE" <<EOF
CORESIGHT_API_KEY=$CS_KEY
CORESIGHT_BASE_URL=https://www.coresightbot.app/api
TELEGRAM_BOT_TOKEN=$TG_TOKEN
TELEGRAM_CHAT_ID=$TG_CHAT
DATABASE_URL=sqlite:///$APP_DIR/backend/data/narrative_radar.db
SCHEDULER_ENABLED=true
CHANGES_INTERVAL_MINUTES=15
EOF
  unset CS_KEY TG_TOKEN
else
  say "Keeping existing settings in $ENV_FILE"
fi
chmod 600 "$ENV_FILE"

# Optional wallet-tracking keys (free plans). Asked only if not set yet; press Enter to skip.
set_env() { # set_env NAME VALUE  (replaces any existing line; value never echoed)
  local tmp; tmp="$(mktemp)"; grep -v "^$1=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$1" "$2" >> "$tmp"; cat "$tmp" > "$ENV_FILE"; rm -f "$tmp"
}
optional_key() { # optional_key NAME "description"
  if ! grep -q "^$1=..*" "$ENV_FILE"; then
    local v=""; read -r -s -p "$2 (press Enter to skip): " v </dev/tty || true; echo
    if [ -n "$v" ]; then set_env "$1" "$v"; fi
  fi
}
say "Optional wallet tracking keys"
optional_key HELIUS_API_KEY "Helius API key (wallet buys/sells; free at helius.dev)"
optional_key SOLANATRACKER_API_KEY "Solana Tracker API key (wallet PnL & discovery; free at solanatracker.io)"

say "Installing the backend"
[ -d "$APP_DIR/.venv" ] || python3 -m venv "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/pip" install -q --upgrade pip
"$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/backend/requirements.txt"

# The dashboard ships pre-built in frontend/dist, so small servers (512 MB) never need Node.js.
if [ ! -f "$APP_DIR/frontend/dist/index.html" ]; then
  say "Building the dashboard"
  if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
    apt-get install -y -qq nodejs >/dev/null
  fi
  (cd "$APP_DIR/frontend" && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent) >/dev/null
fi

mkdir -p "$APP_DIR/backend/data"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

say "Creating the background service"
cat > /etc/systemd/system/narrative-radar.service <<EOF
[Unit]
Description=Narrative Radar
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR/backend
ExecStart=$APP_DIR/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q narrative-radar
systemctl restart narrative-radar

say "Setting up HTTPS and the dashboard password"
IP="$(curl -fsS4 https://api.ipify.org || hostname -I | awk '{print $1}')"
HOST="${IP//./-}.sslip.io"
if [ ! -f /etc/caddy/.nr_auth ]; then
  ask DASH_PASS "Choose a dashboard password (min 8 characters)" secret
  while [ "${#DASH_PASS}" -lt 8 ]; do ask DASH_PASS "Too short. Choose a dashboard password (min 8 characters)" secret; done
  HASH="$(caddy hash-password --plaintext "$DASH_PASS")"
  unset DASH_PASS
  printf '%s' "$HASH" > /etc/caddy/.nr_auth && chmod 600 /etc/caddy/.nr_auth
fi
chmod 600 /etc/caddy/.nr_auth
HASH="$(cat /etc/caddy/.nr_auth)"
cat > /etc/caddy/Caddyfile <<EOF
$HOST {
	encode gzip
	# CORESIGHT webhooks: no dashboard password here; the app verifies CORESIGHT's HMAC signature
	handle /hooks/* {
		reverse_proxy 127.0.0.1:8000
	}
	handle {
		basic_auth {
			admin $HASH
		}
		reverse_proxy 127.0.0.1:8000
	}
}
EOF
systemctl enable -q caddy
systemctl restart caddy

grep -q "^PUBLIC_BASE_URL=" "$ENV_FILE" || set_env PUBLIC_BASE_URL "https://$HOST"
grep -q "^ALERT_TIMEZONE=" "$ENV_FILE" || set_env ALERT_TIMEZONE "Africa/Lagos"
say "Optional: CORESIGHT webhook (calls pushed to this server instantly)"
echo "Webhook URL to add on your CORESIGHT API dashboard: https://$HOST/hooks/coresight"
optional_key CORESIGHT_WEBHOOK_SECRET "CORESIGHT webhook secret (starts with whsec_)"
chown "$APP_USER:$APP_USER" "$ENV_FILE"; chmod 600 "$ENV_FILE"
systemctl restart narrative-radar

say "Opening the firewall for SSH and HTTPS only"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

# wait for the app
for _ in $(seq 1 30); do curl -fs http://127.0.0.1:8000/api/health >/dev/null && break; sleep 2; done
curl -fs http://127.0.0.1:8000/api/health >/dev/null || die "The app did not start. See: journalctl -u narrative-radar -n 50"

cat <<EOF

=====================================================================
 Narrative Radar is running 24/7.

 Dashboard:  https://$HOST
 Username:   admin
 Password:   the one you just chose

 (HTTPS can take a minute to activate the first time.)
 It now collects 30 days of CORESIGHT history, then checks every
 15 minutes. Telegram alerts arrive even when your phone is off.

 Webhook URL:    https://$HOST/hooks/coresight
 Change keys:    sudo bash $APP_DIR/deploy/set_keys.sh
 Update later:   sudo bash $APP_DIR/deploy/update.sh
 Status / logs:  systemctl status narrative-radar
                 journalctl -u narrative-radar -f
=====================================================================
EOF
