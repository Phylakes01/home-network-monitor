@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed or not in PATH.
  echo Install Node.js to run the local dashboard.
  pause
  exit /b 1
)

echo Starting HomeNet Monitor on http://localhost:3000 ...
node server.mjs --open
pause
