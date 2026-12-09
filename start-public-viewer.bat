@echo off
setlocal
cd /d "%~dp0"

where cloudflared >nul 2>nul
if errorlevel 1 (
  echo Cloudflare Tunnel ^(cloudflared^) is not installed yet.
  echo Installing via winget... ^(or run manually: winget install --id Cloudflare.cloudflared -e^)
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  where cloudflared >nul 2>nul
  if errorlevel 1 (
    echo.
    echo Could not find cloudflared in PATH after install. Close this window and re-run start-public-viewer.bat.
    pause
    exit /b 1
  )
)

for /f "delims=" %%T in ('node -e "const fs=require('fs');try{const c=JSON.parse(fs.readFileSync('viewer-config.json','utf8'));console.log(c.shareToken||'')}catch{}"') do set SHARE_TOKEN=%%T

echo.
echo ========================================================
echo   HomeNet Monitor - Public Read-Only Viewer Tunnel
echo   Target Port : http://127.0.0.1:3001 ^(ADMIN PORT 3000 IS NOT EXPOSED^)
if not "%SHARE_TOKEN%"=="" (
  echo   Secret Path : /v/%SHARE_TOKEN%
  echo.
  echo   Combine the https://....trycloudflare.com URL below with:
  echo   /v/%SHARE_TOKEN%
) else (
  echo   NOTE: Make sure start-monitor.bat / node server.mjs is running first!
)
echo   Press Ctrl+C to stop the public tunnel anytime.
echo ========================================================
echo.

cloudflared tunnel --url http://127.0.0.1:3001
pause
