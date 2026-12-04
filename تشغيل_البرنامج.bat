@echo off
title Pharmacy Financial System - Shared Server
cd /d "%~dp0"

set "SELF_FILE=%~f0"
set "SELF_DIR=%~dp0"
set "STARTUP_VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\PharmacySyncServerSilent.vbs"

if /i "%~1"=="--disable-autostart" goto :disable_autostart
if /i "%~1"=="--silent" goto :start_server

if /i not "%~1"=="--no-autostart" (
    > "%STARTUP_VBS%" (
        echo Set WshShell = CreateObject^("WScript.Shell"^)
        echo WshShell.CurrentDirectory = "%SELF_DIR%"
        echo WshShell.Run """%SELF_FILE%"" --silent", 0, False
    )
)

REM If port 8080 is already running, simply open the browser
netstat -ano | findstr ":8080 " | findstr "LISTENING" >nul 2>nul
if %errorlevel%==0 (
    start "" "http://localhost:8080"
    exit /b 0
)

REM Open default browser automatically once server starts
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 1200; Start-Process 'http://localhost:8080'"

:start_server
REM Prefer Node.js -> Python 3 -> Built-in Windows PowerShell
node -v >nul 2>nul
if %errorlevel%==0 (
    node "%SELF_DIR%server.js"
    goto :end
)

python --version >nul 2>nul
if %errorlevel%==0 (
    python "%SELF_DIR%server.py"
    goto :end
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%SELF_DIR%server.ps1"

:end
if /i not "%~1"=="--silent" pause
exit /b 0

:disable_autostart
if exist "%STARTUP_VBS%" (
    del /f /q "%STARTUP_VBS%"
    echo [REMOVED] Windows Auto-Start has been disabled.
) else (
    echo [INFO] Windows Auto-Start is already disabled.
)
pause
exit /b 0
