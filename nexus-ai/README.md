# NEXUS AI: Web3 client acquisition platform

NEXUS finds Web3 projects that may need your services, researches them from public sources, scores them, writes personalised pitches for you to approve, sends approved messages through official channels, reads replies, prepares follow-ups and tracks everything in a CRM.

**Workflow:** Discover → Research → Analyse → Pitch → **You approve** → Send → Reply → Follow up → Convert

It runs as one web app with a background worker. Scheduled jobs keep running when your browser is closed. Times use Africa/Lagos (WAT).

---

## 1. What works today, and what still needs your setup

| Area | Status |
|---|---|
| Accounts, login, your profile (pre-filled from `config/starter-profile.json`), portfolio uploads | Built and tested here |
| All 14 sections (Dashboard to Settings), desktop and mobile | Built and tested here (every page renders, no browser errors) |
| AI Command Center: plain-English instructions, progress, clarification questions | Tested here with the built-in rule-based planner. AI planning needs an AI key (see below). |
| Research reports (facts vs assumptions, sources), scoring 0–100 with reasons | Tested here (facts-only mode). AI analysis needs an AI key. |
| Safety rules: approval, opt-outs, daily limit, sending window, duplicate prevention, emergency stop, WhatsApp 24-hour window, Telegram rules | Tested here with automated tests on a real database |
| Data isolation between users (database row-level security) | Tested here |
| Discovery from DefiLlama (new listings and funding rounds) and job-board feeds | **Not tested live.** The build environment blocks outside websites. The parsers are tested with sample data. When a source fails, NEXUS says so in plain English (this was tested). |
| Claude API, Gemini/OpenAI-compatible AI, Tavily/Brave search | **Not tested live** (no keys here). Each one runs a real test call when you click "Save & test". |
| Gmail (send, drafts, reading replies), Telegram bot, WhatsApp Cloud API | **Not tested live.** These use the official APIs and need your accounts. Connect them on the Integrations page, then send one test message to yourself before contacting prospects. |
| X (Twitter) | Manual by design: NEXUS writes the DM, and you send it and click "Mark as sent". The reason is explained on the Integrations page. |

Nothing is sent to anyone unless you approve it or turn on automation mode yourself. Even in automation mode, every **first** message to a prospect needs your approval.

---

## 2. Services: why, cost, free option, and what happens without them

Everything paid is **optional**. NEXUS never signs up for or buys anything.

| Service | Why it's used | Cost | Free option | Without it |
|---|---|---|---|---|
| **Claude API** (Anthropic) | Understands instructions, analyses research, writes pitches and replies, classifies responses | Pay per use. **It is separate from Claude Pro: Pro does not include API credits.** Roughly $0.15 per project researched and pitched with Opus 5.5, $0.08 with Sonnet 5.5, under $0.01 with Haiku 5.5. Real spending shows in Analytics. Set a spend limit in the Claude Console. | Use a free OpenAI-compatible provider instead (Google Gemini free tier, Groq, or Ollama on your own computer) | Discovery, facts-only research, scoring and the simple command parser still work. Pitch writing, AI analysis and reply suggestions don't. |
| **Tavily** (web search) | Finds announcements, launches, hiring posts and public X posts | 1,000 free searches per month | The free tier is enough for a few discovery runs a day | Discovery uses DefiLlama and job boards only |
| **DefiLlama**, job-board RSS feeds | Newly listed protocols, funding rounds, hiring posts | Free, no key | — | — |
| **Gmail API** | Sends approved emails from your address, saves drafts, reads replies | Free | — | You copy emails, send them yourself, and click "Mark as sent" |
| **Telegram Bot API** | Conversations with people who start your bot | Free | — | No Telegram in the inbox |
| **WhatsApp Cloud API** (Meta) | Messages contacts who opted in, and receives replies | Meta charges per template message (price depends on country). Replies within 24 hours of the customer's message are free. | Meta's test number (up to 5 test recipients) | Copy WhatsApp messages and send them manually |
| **X API** | — | Paid, and automated cold DMs are not allowed | Manual sending (built in) | This is how X works now |
| **Hosting** | Keeps NEXUS and its schedules running 24/7 | A small server with about 1 GB RAM (for example a DigitalOcean droplet; check current prices) | Run it on your own computer while it's switched on | Schedules only run while your computer is on |
| **Database** (PostgreSQL) | Stores everything | Free if it runs on the same server | Supabase free plan (check its current limits and inactivity rules) | Required |

---

## 3. Run it on your computer (development)

You need **Node.js 22 or newer** and **PostgreSQL 15 or newer** installed.

1. Open a terminal in the `nexus-ai` folder and install the packages:

```bash
npm install
```

2. Create your settings file from the example:

```bash
cp .env.example .env
```

3. Generate the encryption key, then paste the output into `.env` as `ENCRYPTION_KEY=`:

```bash
npm run gen-key
```

4. Create an empty database, for example called `nexus`, and set `DATABASE_URL` in `.env` to point at it.

5. Create the tables:

```bash
npm run migrate
```

6. Start the app:

```bash
npm run dev
```

7. Open http://localhost:3000/signup and create your account. The first account gets your pre-filled profile. After that, sign-up closes automatically (see `ALLOW_SIGNUP`).
8. Go to **My Profile** and check everything. Then go to **Integrations** and connect what you want. Finally, go to **Settings** and review the rules.

**Keep development and production separate:** use a different database and a different `.env` file for each. Never copy your real `.env` into the code or commit it. It is already excluded from Git.

## 4. Put it online (production)

**Easiest: the one-command installer (Ubuntu server, logged in as root).** It sets up everything and doesn't touch other apps on the server:

```bash
curl -fsSL https://raw.githubusercontent.com/zaeeynaab/solana-telegram-bot/claude/trusting-hopper-347mdm/nexus-ai/deploy/install.sh | bash
```

Run the same command again any time to update NEXUS. Your settings and data are kept.

**Manual setup**, if you prefer doing each step yourself:

Simplest setup: one small Linux server running both the app and the database.

1. Install Node.js 22 and PostgreSQL on the server, create a database, and clone this repository.
2. In `nexus-ai/`, create `.env`:
   - Use a **new** `ENCRYPTION_KEY`.
   - Set `APP_URL=https://your-domain`.
   - Set the production `DATABASE_URL`.
3. Install, set up the database, and build:

```bash
npm ci
```

```bash
npm run migrate
```

```bash
npm run build
```

4. Start the app (it listens on port 3000):

```bash
npm start
```

   Keep it running with a process manager such as `pm2` or a systemd service.
5. Put HTTPS in front of it. Gmail sign-in on a real domain and WhatsApp webhooks both require HTTPS. [Caddy](https://caddyserver.com) does this automatically with one line: `your-domain { reverse_proxy localhost:3000 }`.
6. Background worker: by default it runs inside the web app (`EMBEDDED_WORKER=true`). If you prefer it separate, set `EMBEDDED_WORKER=false` and also run:

```bash
npm run worker
```

7. Serverless hosting (for example Vercel) can't run a background worker. There you set `EMBEDDED_WORKER=false` and have an external cron call `POST /api/cron` with the header `x-cron-secret: <CRON_SECRET>` every minute. A normal server is simpler and recommended.

Health check: `GET /api/health`.

## 5. Connecting accounts (summary; full steps are on the Integrations page)

- **Claude:** platform.claude.com → API keys → Create key → paste it into Integrations. A small test call runs (costs a fraction of a cent).
- **Gmail:**
  1. In Google Cloud Console, create a project, enable the Gmail API, and set the OAuth consent screen to External with yourself as a test user.
  2. Create an OAuth client of type "Web application" with redirect URI `<APP_URL>/api/integrations/gmail/callback`.
  3. Paste the Client ID and secret into Integrations, then click **Connect Gmail**.
  4. While the Google app is in "Testing", Google ends the connection every 7 days, and you reconnect with one click.
- **Telegram:** message @BotFather, send `/newbot`, and paste the token. Bots can't message people first. NEXUS gives each contact a personal start link to include in your email.
- **WhatsApp:** you need a Meta Business account, a WhatsApp Business phone number, and a permanent access token. After saving, register the webhook URL and verify token shown on the page in your Meta app. Contacts must opt in. Outside the 24-hour window you can only send templates Meta has approved.

## 6. Safety rules built in

- **Approval mode is the default.** First-contact messages always need your approval.
- **Opt-outs are permanent.** "Stop", "unsubscribe" and similar replies are detected even without AI. They block all future messages and cancel pending ones.
- **Limits:**
  - a daily sending limit
  - a sending window and days (Lagos time)
  - a follow-up interval and maximum number of follow-ups
  - follow-ups stop on any reply, decline or opt-out
- **No duplicates:** NEXUS never sends a second first-contact message, or an identical message, to the same person.
- **Emergency stop** (top bar): stops all sending immediately.
- **No sending twice:** messages are reserved before sending. If the result is unknown, the message is marked for you to check and is never retried automatically.
- **Disclosure:** automated follow-ups carry a disclosure line. The Telegram bot says it is automated.
- **No fabrication:**
  - Pitches are written only from your profile. Any link not from your profile or the project, and any figure or price, is flagged for you to check before approving.
  - Research marks facts as verified only when they come from a fetched source.
  - Contacts are kept only if they appear in a source.
  - Prices are never quoted unless your rates policy gives them.
- **Security:**
  - API keys and tokens are encrypted (AES-256-GCM) and only used on the server.
  - Passwords are hashed.
  - Every user's data is isolated by database row-level security.
  - Every action is recorded in the Activity log.
- **Your data:** Settings lets you download all your data, sign out everywhere, or delete your account. Integrations lets you disconnect any service.

## 7. Tests

Run the logic tests (scoring, reply classification, command planner, pitch checks, feed parsing, research validation, email building, encryption, time windows):

```bash
npm test
```

Database tests (safety rules, opt-out effects, data isolation) need a **separate, empty test database** that has been migrated. Migrate it first:

```bash
DATABASE_URL=postgres://user:pass@localhost:5432/nexus_test npm run migrate
```

Then run the tests against it:

```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/nexus_test npm test
```

Never point the tests at your real database.

## 8. Known limitations

- Live integrations (AI, search, Gmail, Telegram, WhatsApp, DefiLlama, job feeds) have not yet been tested against the real services. Test each one with your own account first.
- The default job-board feed addresses may change. Use **Settings → Test job feeds**, and replace any that fail.
- Discovery quality depends on the sources you connect. With only free sources it finds DeFi listings, funding rounds and job posts. Web search adds announcements and X posts.
- Contact details are only ever taken from public pages. Many projects only publish an X account, so those prospects need a manual DM.
- No billing system. The data model already supports multiple users and future plans.

## 9. Project layout

```
config/starter-profile.json   your starting profile (no secrets)
migrations/                   database schema (tables, row-level security)
src/app/(app)/                the 14 sections
src/app/actions/              server actions (all writes happen on the server)
src/app/api/                  Gmail OAuth, WhatsApp webhook, export, cron, health
src/lib/engine/               discovery, research, scoring, pitches, outbox, inbox, follow-ups, commands
src/lib/sources/              DefiLlama, web search, job feeds, website analysis (with safety limits)
src/lib/channels/             Gmail, Telegram, WhatsApp
src/lib/ai/                   Claude and OpenAI-compatible providers
src/worker/                   background task queue and schedules
tests/                        automated tests
```
