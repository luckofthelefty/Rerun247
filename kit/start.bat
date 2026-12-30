@echo off
setlocal
cd /d "%~dp0"
title Rerun 24/7

docker version >nul 2>&1
if errorlevel 1 (
  echo Docker Desktop is not running.
  echo.
  echo Start Docker Desktop, wait until it says "Engine running", then run this again.
  echo If it is not installed yet, get it from https://www.docker.com/products/docker-desktop/
  echo.
  pause
  exit /b 1
)

if not exist ".env" call :ask_folder

echo.
echo Starting Rerun 24/7. The first time takes a few minutes while it downloads what it needs.
echo.
docker compose up -d --build
if errorlevel 1 (
  echo.
  echo It did not start. The lines above say why.
  echo.
  pause
  exit /b 1
)

echo.
echo It is running. You can close this window.
echo The page: http://localhost:8780
if not defined AO_NO_BROWSER start "" "http://localhost:8780"
timeout /t 6 >nul
exit /b 0

:ask_folder
echo Where are your videos?
echo.
echo   Drag the folder onto this window, or type its path, and press Enter.
echo   Press Enter alone to use the "videos" folder next to this file.
echo.
set "VIDEOS="
set /p "VIDEOS=Folder: "
if not defined VIDEOS goto own_folder
set "VIDEOS=%VIDEOS:"=%"
if not exist "%VIDEOS%\" (
  echo.
  echo That folder was not found: %VIDEOS%
  echo.
  goto ask_folder
)
> ".env" echo VIDEOS='%VIDEOS%'
exit /b 0

:own_folder
if not exist "videos\" mkdir "videos"
> ".env" echo VIDEOS='./videos'
exit /b 0
