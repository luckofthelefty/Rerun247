@echo off
setlocal
cd /d "%~dp0"
title Rerun 24/7
echo Stopping Rerun 24/7. Settings and the schedule are kept.
docker compose down
echo.
echo Stopped. Run start.bat to start it again.
timeout /t 5 >nul
