@echo off
chcp 65001 >nul
title Music Workbench - Local Service
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18 or newer is required. Please install Node.js and try again.
  pause
  exit /b 1
)
set "SETUP=%~dp0scripts\setup-ffmpeg.ps1"
if exist "%SETUP%" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SETUP%"
  if errorlevel 1 (
    echo.
    echo FFmpeg setup failed. Check the network or run scripts\setup-ffmpeg.ps1 manually.
    pause
    exit /b 1
  )
)
node "ALAC-Encoder\workbench\server.mjs" --open
if errorlevel 1 pause
