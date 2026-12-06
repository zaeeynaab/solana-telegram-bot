#!/usr/bin/env bash
# NEXUS AI one-command installer / updater for Ubuntu 22.04+ (run as root).
# Safe to run again: it updates the code, keeps your settings and data.
# It does not touch other apps on the server (e.g. narrative-radar, Caddy).
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/zaeeynaab/solana-telegram-bot.git}"
BRANCH="${BRANCH:-claude/trusting-hopper-347mdm}"
BASE=/opt/nexus
APP="$BASE/repo/nexus-ai"
PORT="${PORT:-3000}"
SVC=nexus-ai

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mSTOPPED: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run this as root."
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || die "This installer supports Ubuntu only (found: ${ID:-unknown})."
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

say "Step 1/8: Checking disk space"
avail_kb=$(df -Pk / | awk 'NR==2{print $4}')
[ "$avail_kb" -gt $((4*1024*1024)) ] || die "Less than 4 GB of free disk space. Free some space or enlarge the disk."

say "Step 2/8: Making sure there is enough memory (swap)"
swap_mb=$(free -m | awk '/^Swap:/{print $2}')
if [ "$swap_mb" -lt 2000 ] && [ ! -f /swapfile2 ]; then
  fallocate -l 2G /swapfile2 && chmod 600 /swapfile2 && mkswap /swapfile2 >/dev/null && swapon /swapfile2
  grep -q '^/swapfile2 ' /etc/fstab || echo '/swapfile2 none swap sw 0 0' >> /etc/fstab
  echo "Added 2 GB swap."
else
  echo "Swap is fine (${swap_mb} MB)."
fi

say "Step 3/8: Installing Node.js 22, Git and PostgreSQL"
apt-get update -qq
apt-get install -y -qq curl ca-certificates git postgresql openssl >/dev/null
node_major=$(node -v 2>/dev/null | sed 's/^v\([0-9]*\).*/\1/' || echo 0)
if [ "${node_major:-0}" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "Node $(node -v), $(psql --version | head -1)"
systemctl enable -q --now postgresql

say "Step 4/8: Creating the NEXUS user and downloading the code"
cd /
id nexus >/dev/null 2>&1 || useradd --system --create-home --home-dir "$BASE" --shell /usr/sbin/nologin nexus
mkdir -p "$BASE" && chown nexus:nexus "$BASE"
if [ -d "$BASE/repo/.git" ]; then
  sudo -u nexus -H git -C "$BASE/repo" fetch -q origin "$BRANCH"
  sudo -u nexus -H git -C "$BASE/repo" checkout -q -B "$BRANCH" FETCH_HEAD
else
  sudo -u nexus -H git clone -q --depth 50 -b "$BRANCH" "$REPO_URL" "$BASE/repo"
fi
[ -f "$APP/package.json" ] || die "Could not find the NEXUS code after download."

say "Step 5/8: Setting up the database and settings"
if [ ! -f "$APP/.env" ]; then
  DB_PASS=$(openssl rand -hex 24)
  if sudo -u postgres psql -tAc "select 1 from pg_roles where rolname='nexus'" | grep -q 1; then
    sudo -u postgres psql -qc "alter role nexus with login createrole password '$DB_PASS';"
  else
    sudo -u postgres psql -qc "create role nexus with login createrole password '$DB_PASS';"
  fi
  sudo -u postgres psql -tAc "select 1 from pg_database where datname='nexus'" | grep -q 1 \
    || sudo -u postgres psql -qc "create database nexus owner nexus;"
  IP=$(hostname -I | awk '{print $1}')
  KEY=$(openssl rand -base64 32)
  umask 077
  cat > "$APP/.env" <<ENV
DATABASE_URL=postgres://nexus:${DB_PASS}@localhost:5432/nexus
APP_URL=http://${IP}:${PORT}
ENCRYPTION_KEY=${KEY}
ALLOW_SIGNUP=first-user-only
EMBEDDED_WORKER=true
WORKER_CONCURRENCY=2
ENV
  chown nexus:nexus "$APP/.env" && chmod 600 "$APP/.env"
  echo "Created $APP/.env (database password and encryption key generated; nothing printed)."
else
  echo "Keeping your existing settings file."
fi

say "Step 6/8: Installing packages and preparing the database (a few minutes)"
cd "$APP"
sudo -u nexus -H npm ci --no-audit --no-fund --loglevel=error
sudo -u nexus -H npm run -s migrate

say "Step 7/8: Building the app (5-15 minutes on a small server; please wait)"
sudo -u nexus -H env NODE_OPTIONS=--max-old-space-size=1536 NEXT_TELEMETRY_DISABLED=1 npm run -s build

say "Step 8/8: Starting NEXUS and keeping it running"
BIND=0.0.0.0
if grep -q '^APP_URL=https://' "$APP/.env"; then BIND=127.0.0.1; fi   # behind Caddy (https.sh)
cat > /etc/systemd/system/$SVC.service <<UNIT
[Unit]
Description=NEXUS AI
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=nexus
WorkingDirectory=$APP
Environment=NODE_ENV=production PORT=$PORT HOSTNAME=$BIND NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=512
ExecStart=$(command -v npm) start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q $SVC
systemctl restart $SVC
if [ "$BIND" = 0.0.0.0 ] && command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then ufw allow "$PORT"/tcp >/dev/null; fi
if [ -f /etc/caddy/nexus.caddy ] && ! grep -qxF "import /etc/caddy/nexus.caddy" /etc/caddy/Caddyfile; then
  printf '\nimport /etc/caddy/nexus.caddy\n' >> /etc/caddy/Caddyfile && systemctl reload caddy || true
fi

for _ in $(seq 1 30); do curl -fs "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep 2; done
curl -fs "http://127.0.0.1:$PORT/api/health" >/dev/null || die "NEXUS did not start. Send a screenshot of: journalctl -u $SVC -n 40 --no-pager"

URL=$(grep '^APP_URL=' "$APP/.env" | cut -d= -f2-)
printf '\n\033[1;32mDONE! NEXUS is running.\033[0m\nOpen this on your phone:  %s\n(Your other apps were not changed.)\n\n' "$URL"
