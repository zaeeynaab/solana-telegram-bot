#!/usr/bin/env bash
# Narrative Radar: one-step start for macOS / Linux.
# First run installs everything; later runs just start the app.
set -e
cd "$(dirname "$0")"

command -v python3 >/dev/null || { echo "Python 3 is not installed. Get it from https://www.python.org/downloads/"; exit 1; }
command -v npm >/dev/null || { echo "Node.js is not installed. Get the LTS version from https://nodejs.org/"; exit 1; }

if [ ! -f backend/.env ]; then
  cp .env.example backend/.env
  echo
  echo "Created backend/.env. Open it in a text editor, fill in CORESIGHT_API_KEY,"
  echo "TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID, save it, then run this script again."
  exit 0
fi

if [ ! -d .venv ]; then
  echo "Installing the backend (first run only)..."
  python3 -m venv .venv
fi
.venv/bin/pip install -q -r backend/requirements.txt

if [ ! -f frontend/dist/index.html ]; then
  echo "Building the dashboard (first run only)..."
  (cd frontend && npm install --no-audit --no-fund && npm run build)
fi

echo
echo "Narrative Radar is running. Open http://localhost:8000 in your browser."
echo "Keep this window open; close it (or press Ctrl+C) to stop."
cd backend && exec ../.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
