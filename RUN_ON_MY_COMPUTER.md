# Running Narrative Radar on your own computer

Narrative Radar collects data and sends Telegram alerts **while it is running**. Leave it running (and the computer
awake) to keep collecting. When it is stopped nothing is lost: it catches up on the next start, as long as the gap
is shorter than your CORESIGHT plan's history window (30 days on Starter).

## 1. Install two free programs (one time)

* **Python 3.11 or newer**: https://www.python.org/downloads/
  On Windows, tick **"Add python.exe to PATH"** on the first installer screen.
* **Node.js (LTS)**: https://nodejs.org/

## 2. Download Narrative Radar

1. Open https://github.com/zaeeynaab/solana-telegram-bot
2. Switch to the branch **claude/narrative-radar-solana-jsc1hg** (branch menu, top left), or use `main` once it has been merged.
3. Click **Code → Download ZIP**, and unzip it somewhere easy, such as your Documents folder.

## 3. Start it

* **Windows:** double-click **`start.bat`**.
* **Mac:** open Terminal, type `bash ` (with a space), drag `start.sh` into the window, and press Enter.

The first time, it creates a settings file and opens it (Windows) or tells you where it is (`backend/.env`).
Fill in these three lines, save, and start it again:

```
CORESIGHT_API_KEY=your CORESIGHT key (from coresightbot.app/api/dashboard)
TELEGRAM_BOT_TOKEN=your bot token (from @BotFather)
TELEGRAM_CHAT_ID=your Telegram chat id
```

Use **new** keys if you rotated them. This file stays on your computer only; never share or upload it.

The second start installs everything (a few minutes, first time only), then shows
**"Narrative Radar is running"**. Open **http://localhost:8000** in your browser.

Within about a minute it detects your plan, collects the last 30 days of CORESIGHT calls, and starts checking for
new ones every 15 minutes.

## 4. Everyday use

* Keep the black window open; closing it stops the app.
* To start again later, run `start.bat` / `start.sh` again. Your data is kept in `backend/data/`.
* Alerts, thresholds and intervals can be changed in the dashboard (Alerts and Settings pages).
* To keep the computer from sleeping: Windows: Settings → System → Power → Sleep: Never (when plugged in).
  Mac: System Settings → Battery/Energy → "Prevent automatic sleeping when the display is off".

## Troubleshooting

| Problem | Fix |
|---|---|
| "Python is not installed" | Install Python (step 1); on Windows re-run the installer and tick "Add to PATH". |
| "Node.js is not installed" | Install Node.js LTS (step 1), then close and reopen the window. |
| Dashboard says "CORESIGHT rejected the API key" | Fix `CORESIGHT_API_KEY` in `backend/.env`, then restart. |
| No Telegram messages | In Telegram, open your bot and press **Start**; check the token and chat id; use **Send test message** on the Alerts page. |
| "Address already in use" | Narrative Radar is already running in another window. |
