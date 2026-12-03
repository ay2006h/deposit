@echo off
title Pharmacy Financial System - Shared Server
cd /d "%~dp0"

REM If port 8080 is already running, simply open the browser
netstat -ano | findstr ":8080 " | findstr "LISTENING" >nul 2>nul
if %errorlevel%==0 (
    start "" "http://localhost:8080"
    exit /b 0
)

REM Open default browser automatically once server starts
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 1200; Start-Process 'http://localhost:8080'"

REM Prefer Node.js -> Python 3 -> Built-in Windows PowerShell
node -v >nul 2>nul
if %errorlevel%==0 (
    node server.js
    goto :end
)

python --version >nul 2>nul
if %errorlevel%==0 (
    python server.py
    goto :end
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"

:end
pause
