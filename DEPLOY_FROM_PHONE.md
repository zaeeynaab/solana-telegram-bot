# Put Narrative Radar on a cloud server, from your phone

About 15 minutes, done entirely in your phone's browser. Afterwards Narrative Radar runs **24/7 on the server**:
it keeps collecting data and sending Telegram alerts while your phone is off or offline.

Cost: **$4/month** (DigitalOcean's smallest "Basic" server, 512 MB, which is enough). New accounts may be asked for a small prepayment the first time; it becomes credit toward your bills. You can delete the server at any time to stop paying.

Have these ready (use the **new** keys if you rotated them):
* your CORESIGHT API key (coresightbot.app/api/dashboard)
* your Telegram bot token (@BotFather) and your Telegram chat id
* a new password for the dashboard (at least 8 characters)

## 1. Create the server (DigitalOcean)

1. In your phone browser, go to **https://cloud.digitalocean.com/registrations/new** and sign up (a card or PayPal is required).
2. Tap **Create → Droplets**.
3. **Region:** any (for example Frankfurt or New York).
4. **Image:** **Ubuntu 24.04 (LTS) x64**.
5. **Size:** **Basic → Regular → $4/month** (512 MB RAM).
6. **Authentication:** choose **Password** and set a strong root password. Save it in your password manager.
7. Tap **Create Droplet** and wait about a minute until it shows an IP address.

## 2. Open the server's console in your browser

1. Tap your new droplet.
2. Tap **Access → Launch Droplet Console** (it opens a black terminal in the browser).
3. If it asks you to log in: user `root`, then the root password from step 1.6.

## 3. Run the one-command setup

Copy this whole line, paste it into the console (long-press → Paste), and press Enter:

```
curl -fsSL https://raw.githubusercontent.com/zaeeynaab/solana-telegram-bot/claude/narrative-radar-solana-jsc1hg/deploy/setup_server.sh | sudo bash
```

It installs everything (5–10 minutes), then asks you for:

1. **CORESIGHT API key**: paste it. Nothing appears while you type or paste secrets; that's normal. Press Enter.
2. **Telegram bot token**: paste and press Enter.
3. **Telegram chat id**: type and press Enter.
4. **Dashboard password**: type your new password and press Enter.

When it finishes, it prints a box like this:

```
 Dashboard:  https://203-0-113-10.sslip.io
 Username:   admin
```

## 4. Open your dashboard

Open that `https://…sslip.io` address on your phone (bookmark it, or "Add to Home Screen"). Log in with
username **admin** and your dashboard password. The first visit can take a minute while HTTPS activates.

Within a few minutes it collects the last 30 days of CORESIGHT calls. New calls are checked every 15 minutes, and
alerts go to your Telegram.

## Afterwards

* **Nothing to keep open.** You can close the console and switch your phone off.
* **Updates:** open the console again and run `sudo bash /opt/narrative-radar/deploy/update.sh`
* **Is it running?** `systemctl status narrative-radar` (look for "active (running)").
* **Logs:** `journalctl -u narrative-radar -n 50`
* **Change keys:** `sudo nano /opt/narrative-radar/backend/.env`, edit, save (Ctrl+O, Enter, Ctrl+X), then
  `sudo systemctl restart narrative-radar`
* **Stop paying:** in DigitalOcean, open the droplet → **Destroy**. Export your data first from the dashboard's
  Settings page (CSV/JSON) if you want to keep it.

## Troubleshooting

| Problem | Fix |
|---|---|
| The dashboard address doesn't load | Wait 1–2 minutes (HTTPS is being issued), then reload. Check `systemctl status caddy`. |
| "CORESIGHT rejected the API key" on the dashboard | Fix the key in `.env` (see "Change keys"). |
| No Telegram alerts | Open your bot in Telegram and press **Start**; use **Send test message** on the Alerts page. |
| Setup stopped with an error | Run the same command again; it is safe to repeat. Send the error text to your developer. |
