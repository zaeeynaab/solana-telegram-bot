#!/usr/bin/env bash
# Change a key or password on the server, then restart Narrative Radar.
#   sudo bash /opt/narrative-radar/deploy/set_keys.sh
set -euo pipefail
APP_DIR="/opt/narrative-radar"
ENV_FILE="$APP_DIR/backend/.env"
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }
[ -f "$ENV_FILE" ] || { echo "Settings file not found. Run the setup command first."; exit 1; }

set_env() { local tmp; tmp="$(mktemp)"; grep -v "^$1=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$1" "$2" >> "$tmp"; cat "$tmp" > "$ENV_FILE"; rm -f "$tmp"; chmod 600 "$ENV_FILE"; }
status() { grep -q "^$1=..*" "$ENV_FILE" && echo "set" || echo "not set"; }

echo
echo "Which one do you want to change?"
echo "  1) CORESIGHT API key        ($(status CORESIGHT_API_KEY))"
echo "  2) Telegram bot token       ($(status TELEGRAM_BOT_TOKEN))"
echo "  3) Telegram chat id         ($(status TELEGRAM_CHAT_ID))"
echo "  4) Helius API key           ($(status HELIUS_API_KEY))"
echo "  5) Solana Tracker API key   ($(status SOLANATRACKER_API_KEY))"
echo "  6) Dashboard password"
echo "  7) CORESIGHT webhook secret ($(status CORESIGHT_WEBHOOK_SECRET))"
echo "  8) Telegram group for wallet alerts ($(status TELEGRAM_WALLET_CHAT_ID))"
read -r -p "Type a number and press Enter: " choice </dev/tty
case "$choice" in
  1) var=CORESIGHT_API_KEY ;; 2) var=TELEGRAM_BOT_TOKEN ;; 3) var=TELEGRAM_CHAT_ID ;;
  4) var=HELIUS_API_KEY ;; 5) var=SOLANATRACKER_API_KEY ;; 7) var=CORESIGHT_WEBHOOK_SECRET ;;
  6) read -r -s -p "New dashboard password (min 8 characters): " p </dev/tty; echo
     [ "${#p}" -ge 8 ] || { echo "Too short. Nothing changed."; exit 1; }
     caddy hash-password --plaintext "$p" > /etc/caddy/.nr_auth; unset p; chmod 600 /etc/caddy/.nr_auth
     h="$(cat /etc/caddy/.nr_auth)"; sed -i "s|^\(\s*admin \).*|\1$h|" /etc/caddy/Caddyfile
     systemctl reload caddy || systemctl restart caddy
     echo "Dashboard password changed."; exit 0 ;;
  8) TOKEN="$(grep "^TELEGRAM_BOT_TOKEN=" "$ENV_FILE" | cut -d= -f2-)"
     [ -n "$TOKEN" ] || { echo "Set the Telegram bot token first (option 2)."; exit 1; }
     echo "Looking for groups your bot is in (send a message in the group first)..."
     curl -fsS "https://api.telegram.org/bot$TOKEN/getUpdates" | python3 -c '
import json, sys
seen = {}
for u in json.load(sys.stdin).get("result", []):
    for k in ("message", "my_chat_member", "channel_post", "edited_message"):
        c = (u.get(k) or {}).get("chat")
        if c and c.get("type") in ("group", "supergroup", "channel"):
            seen[c["id"]] = c.get("title") or "?"
for i, (cid, title) in enumerate(seen.items(), 1):
    print(f"{i}) {title}  [{cid}]")
open("/tmp/nr_groups", "w").write("\n".join(str(c) for c in seen))
' || { echo "Could not reach Telegram."; exit 1; }
     [ -s /tmp/nr_groups ] || { echo "No group found. Add the bot to your group, send any message there, then try again."; exit 1; }
     read -r -p "Type the number of your wallet alerts group: " n </dev/tty
     v="$(sed -n "${n}p" /tmp/nr_groups)"; rm -f /tmp/nr_groups
     [ -n "$v" ] || { echo "Invalid choice. Nothing changed."; exit 1; }
     set_env TELEGRAM_WALLET_CHAT_ID "$v"; chown narrative:narrative "$ENV_FILE"
     systemctl restart narrative-radar
     echo "Saved. Wallet alerts will now go to that group."; exit 0 ;;
  *) echo "Nothing changed."; exit 1 ;;
esac
if [ "$var" = TELEGRAM_CHAT_ID ]; then read -r -p "New value: " v </dev/tty; else read -r -s -p "Paste the new value (hidden): " v </dev/tty; echo; fi
[ -n "$v" ] || { echo "Empty. Nothing changed."; exit 1; }
set_env "$var" "$v"; unset v
chown narrative:narrative "$ENV_FILE"
systemctl restart narrative-radar
echo "Saved. Narrative Radar restarted with the new $var."
