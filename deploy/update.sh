#!/usr/bin/env bash
# Update Narrative Radar on the server to the latest code. Settings and data are kept.
set -euo pipefail
APP_DIR="/opt/narrative-radar"
BRANCH="${NR_BRANCH:-$(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)}"
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }
git config --global --add safe.directory "$APP_DIR"
git -C "$APP_DIR" fetch -q origin "$BRANCH"
git -C "$APP_DIR" checkout -q -B "$BRANCH" FETCH_HEAD
"$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/backend/requirements.txt"
(cd "$APP_DIR/frontend" && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent) >/dev/null
chown -R narrative:narrative "$APP_DIR"
systemctl restart narrative-radar
echo "Updated to $(git -C "$APP_DIR" log -1 --format='%h %s')"
