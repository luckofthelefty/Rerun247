@echo off
setlocal
cd /d "%~dp0"
title Rerun 24/7
docker compose logs --no-color --tail 2000 > "rerun247-log.txt" 2>&1
echo The last lines of the log are in rerun247-log.txt, next to this file.
echo Send that file along when something is not working.
timeout /t 8 >nul
