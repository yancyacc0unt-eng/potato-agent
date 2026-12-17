@echo off
setlocal
cd /d "%~dp0"
rem One-click build: tests -> WebView2 host -> dist\PotatoAgent -> zip + SHA256.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-desktop.ps1" %*
set "BUILD_EXIT=%ERRORLEVEL%"
if not "%BUILD_EXIT%"=="0" (
    echo.
    echo Build failed. Read the messages above.
    pause
)
exit /b %BUILD_EXIT%
