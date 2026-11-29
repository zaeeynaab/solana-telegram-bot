@echo off
REM Narrative Radar: one-step start for Windows. Double-click this file.
cd /d "%~dp0"

where python >nul 2>nul || (echo Python is not installed. Get it from https://www.python.org/downloads/ and tick "Add python.exe to PATH". & pause & exit /b 1)
where npm >nul 2>nul || (echo Node.js is not installed. Get the LTS version from https://nodejs.org/ & pause & exit /b 1)

if not exist backend\.env (
  copy .env.example backend\.env >nul
  echo.
  echo Created backend\.env. Open it with Notepad, fill in CORESIGHT_API_KEY,
  echo TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID, save it, then double-click start.bat again.
  notepad backend\.env
  pause
  exit /b 0
)

if not exist .venv (
  echo Installing the backend, first run only...
  python -m venv .venv || (pause & exit /b 1)
)
.venv\Scripts\pip install -q -r backend\requirements.txt || (pause & exit /b 1)

if not exist frontend\dist\index.html (
  echo Building the dashboard, first run only...
  pushd frontend
  call npm install --no-audit --no-fund || (popd & pause & exit /b 1)
  call npm run build || (popd & pause & exit /b 1)
  popd
)

echo.
echo Narrative Radar is running. Open http://localhost:8000 in your browser.
echo Keep this window open; close it to stop.
cd backend
..\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000
pause
