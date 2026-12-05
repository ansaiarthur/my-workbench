@echo off
REM One-click launcher for my-workbench. Double-click this file.
REM Why a .bat wrapper: Windows opens .ps1 in Notepad on double-click instead of running it.
REM -ExecutionPolicy Bypass avoids requiring the user to change system script policy.
REM Arguments are passed through, so "start.bat -Port 8762" also works.
REM Kept pure ASCII on purpose: cmd uses the OEM codepage, so UTF-8 Chinese would garble here.

setlocal
cd /d "%~dp0"

where powershell >nul 2>nul
if errorlevel 1 (
    echo.
    echo   PowerShell not found.
    echo   You can still run manually in this folder:  node server.js
    echo.
    pause
    exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*

if errorlevel 1 (
    echo.
    echo   Startup failed. See the message above.
    pause
)
endlocal
