@echo off
setlocal
cd /d "%~dp0"
rem One-click build-if-needed and launch the WebView2 desktop app.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-desktop.ps1" -ForLaunch
if errorlevel 1 (
    echo.
    echo Failed to build or locate the WebView2 desktop app. Read the messages above.
    pause
    exit /b 1
)
start "" "%~dp0dist\PotatoAgent\PotatoAgent.exe"
exit /b 0
