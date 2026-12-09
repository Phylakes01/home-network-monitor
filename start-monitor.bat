@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed or not in PATH.
  echo Opening standalone index.html in your browser instead...
  start "" "%~dp0index.html"
  pause
  exit /b 1
)

echo Starting HomeNet Monitor Live ICMP Ping Agent on http://localhost:3000 ...
node server.mjs --open
pause
