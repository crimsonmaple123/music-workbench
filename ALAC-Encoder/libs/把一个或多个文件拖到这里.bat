@echo off
chcp 65001 >nul
title Music Workbench - ALAC Encoder (libs entry)
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18 or newer is required. Please install Node.js and try again.
  pause
  exit /b 1
)
node "%~dp0..\workbench\alac-cli.mjs" %*
set "MW_EXIT=%ERRORLEVEL%"
echo.
echo Press any key to close...
pause >nul
exit /b %MW_EXIT%